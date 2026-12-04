import { nativeImage, type NativeImage } from "electron";
import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, open, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkImageDimensions, fittedImageSize, pngHeader, MAX_IMAGE_BYTES, MAX_SOURCE_BYTES, MAX_SOURCE_PIXELS,
  MAX_SOURCE_SIDE, type ImageMeta, type ImageMime } from "./visionInput";

type SourceInfo = { width:number; height:number; size:number };
type ImageDecoder = { executable:string; args:string[]; cwd:string };
const draftKey = randomBytes(32);
let decoding = false;

function normalizePixels(bytes:Buffer, decoder:ImageDecoder) {
  if(decoding)throw new Error("正在处理图片，请稍后重新添加");
  decoding=true;
  return new Promise<{data:Buffer;width:number;height:number}>((resolve,reject)=>{
    const child=execFile(decoder.executable,decoder.args,{
      cwd:decoder.cwd,windowsHide:true,timeout:30000,maxBuffer:70*1024*1024,encoding:"buffer",
    },(error,stdout,stderr)=>{
      decoding=false;
      if(error){
        const reason=stderr.toString("utf8").trim();
        const messages:Record<string,string>={
          FORMAT:"图片格式不支持，请选择 PNG、JPEG、静态 WebP 或 BMP",
          PIXELS:"图片超过安全解码上限（6400 万像素，单边 32768）",
          BYTES:"原始图片不得超过 50 MiB",
          ANIMATED:"暂不支持动态图片",
          DAMAGED:"图片已截断或损坏，无法解码",
        };
        reject(new Error(messages[reason]??"图片解码器未完成，请检查应用或尝试较小的图片"));
        return;
      }
      try {
        const end=stdout.indexOf(10);
        if(end<1||end>128)throw new Error();
        const {width,height}=JSON.parse(stdout.toString("ascii",0,end));
        if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height))throw new Error();
        resolve({width,height,data:stdout.subarray(end+1)});
      } catch {reject(new Error("图片解码器返回的数据无效"));}
    });
    child.stdin?.on("error",()=>{}).end(bytes);
  });
}

export async function decodeImage(bytes:Buffer, originalName:string, decoder:ImageDecoder) {
  if (!bytes.length) throw new Error("图片文件为空");
  if (bytes.length > MAX_SOURCE_BYTES) throw new Error("原始图片不得超过 50 MiB");
  const jpeg=bytes[0]===0xff && bytes[1]===0xd8;
  const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const {width,height,data}=png ? {...pngHeader(bytes),data:bytes} : await normalizePixels(bytes,decoder);
  if (!width || !height || width > MAX_SOURCE_SIDE || height > MAX_SOURCE_SIDE || width * height > MAX_SOURCE_PIXELS)
    throw new Error("图片超过安全解码上限（6400 万像素，单边 32768）");
  const mime=jpeg?"image/jpeg":"image/png";
  const original=path.basename(originalName).replace(/[\x00-\x1f\x7f]/g,"").slice(0,134);
  const name=(mime==="image/jpeg"?/\.jpe?g$/i:/\.png$/i).test(original)
    ? original : (path.parse(original).name || "图片")+(jpeg?".jpg":".png");
  const image=nativeImage.createFromBuffer(data);
  if (image.isEmpty()) throw new Error("图片无法解码");
  return encodeWithin(image,name,mime,{width,height,size:bytes.length},MAX_IMAGE_BYTES);
}

function encodeWithin(image: NativeImage, name: string, mime: ImageMime, source: SourceInfo, budget: number) {
  const dimensions = image.getSize();
  for (let scale = 1; scale >= 0.2; scale *= 0.78) {
    const size = fittedImageSize(dimensions.width, dimensions.height, scale);
    const resized = size.width === dimensions.width && size.height === dimensions.height
      ? image : image.resize({...size, quality:"best"});
    if (mime === "image/png") {
      const png = resized.toPNG();
      if (png.length && png.length <= budget) return prepared(png, name, mime, size, source);
      // Preserve transparency rather than implicitly replacing it with a background.
      const pixels = resized.toBitmap();
      let hasAlpha = false;
      for (let index = 3; index < pixels.length; index += 4) {
        if (pixels[index] !== 255) { hasAlpha = true; break; }
      }
      if (hasAlpha) continue;
    }
    for (const quality of [94, 87, 78, 68]) {
      const jpeg = resized.toJPEG(quality);
      if (jpeg.length && jpeg.length <= budget) return prepared(jpeg, name.replace(/\.png$/i,".jpg"), "image/jpeg", size, source);
    }
  }
  throw new Error("自动处理后仍超过图片发送限制，请裁剪图片或将超长截图分成多张");
}

function prepared(bytes: Buffer, name: string, mime: ImageMime, size: {width:number;height:number}, source: SourceInfo) {
  checkImageDimensions(size.width, size.height);
  const meta:ImageMeta = {id:randomUUID().replace(/-/g,""),name,mime,size:bytes.length,...size,
    sha256:createHash("sha256").update(bytes).digest("hex")};
  return {meta,bytes,source};
}

export type PreparedImage = ReturnType<typeof prepared>;

function signDraft(file:PreparedImage) {
  const {meta,source}=file;
  return createHmac("sha256",draftKey).update(JSON.stringify([
    meta.name,meta.mime,meta.width,meta.height,meta.sha256,source.width,source.height,source.size,
  ])).digest();
}

export function rendererImage(file:PreparedImage) {
  const {meta, source}=file;
  return {name:meta.name,mime:meta.mime,width:meta.width,height:meta.height,source,
    bytes:new Uint8Array(file.bytes),proof:signDraft(file).toString("hex")};
}

export function verifiedDraft(value:unknown):PreparedImage {
  const entry = value as Partial<ReturnType<typeof rendererImage>> | null;
  if (typeof entry?.name !== "string" || !entry.source || !(entry.bytes instanceof Uint8Array) ||
      entry.bytes.byteLength<1 || entry.bytes.byteLength>MAX_IMAGE_BYTES ||
      typeof entry.proof!=="string" || !/^[0-9a-f]{64}$/.test(entry.proof) ||
      (entry.mime!=="image/png" && entry.mime!=="image/jpeg") ||
      typeof entry.width!=="number" || typeof entry.height!=="number")
    throw new Error("图片尚未处理，请重新添加");
  const file=prepared(Buffer.from(entry.bytes),entry.name,entry.mime,{width:entry.width,height:entry.height},entry.source);
  if(!timingSafeEqual(Buffer.from(entry.proof,"hex"),signDraft(file))) throw new Error("待发送图片校验失败，请重新添加");
  return file;
}

export function fitImagesToTurn(files:PreparedImage[],limit:number) {
  let total=files.reduce((sum,file)=>sum+file.bytes.length,0);
  return files.map(file=>{
    if(total<=limit) return file;
    const budget=Math.max(Math.floor(limit/files.length),file.bytes.length-(total-limit));
    if(file.bytes.length<=budget) return file;
    const smaller=encodeWithin(nativeImage.createFromBuffer(file.bytes),file.meta.name,file.meta.mime,file.source,budget);
    total-=file.bytes.length-smaller.bytes.length;
    return smaller;
  });
}

export async function readSelectedImage(file:string, decoder:ImageDecoder) {
  const info=await lstat(file);
  if (!info.isFile() || !info.size || info.size>MAX_SOURCE_BYTES) throw new Error("请选择不超过 50 MiB 的本地图片文件");
  const handle=await open(file,"r");
  try {
    const buffer=Buffer.alloc(info.size+1);
    const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
    if (bytesRead!==info.size) throw new Error("图片在读取时发生变化");
    return decodeImage(buffer.subarray(0,bytesRead),path.basename(file),decoder);
  } finally {await handle.close();}
}

async function directory(dataDir:string) {
  const parent=await realpath(dataDir);
  const root=path.join(parent,"message-images");
  await mkdir(root,{recursive:true,mode:0o700});
  if (path.relative(root,await realpath(root)) || (await lstat(root)).isSymbolicLink()) throw new Error("受管图片目录不可用");
  return root;
}

export async function persistImage(dataDir:string, meta:ImageMeta, bytes:Buffer) {
  const root=await directory(dataDir);
  await writeFile(path.join(root,meta.id),bytes,{mode:0o600,flag:"wx"});
}

export async function readHistoryImage(dataDir:string, meta:ImageMeta) {
  if (!/^[a-f0-9]{32}$/.test(meta.id) || meta.size<1 || meta.size>MAX_IMAGE_BYTES) throw new Error("无效的图片引用");
  const file=path.join(await directory(dataDir),meta.id);
  const info=await lstat(file);
  if (!info.isFile() || info.size!==meta.size || path.relative(file,await realpath(file))) throw new Error("历史图片不可用");
  const handle=await open(file,"r");
  try {
    const data=Buffer.alloc(meta.size+1);
    const {bytesRead}=await handle.read(data,0,data.length,0);
    const image=data.subarray(0,bytesRead);
    if (bytesRead!==meta.size || createHash("sha256").update(image).digest("hex")!==meta.sha256) throw new Error("历史图片完整性检查失败");
    return `data:${meta.mime};base64,${image.toString("base64")}`;
  } finally {await handle.close();}
}
