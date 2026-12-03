import { nativeImage } from "electron";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkImageDimensions, imageHeader, MAX_IMAGE_BYTES, MAX_SOURCE_BYTES, type ImageMeta } from "./visionInput";

export function decodeImage(bytes: Buffer, originalName: string) {
  if (!bytes.length || bytes.length > MAX_SOURCE_BYTES) throw new Error("原始图片不得超过 10 MiB");
  const {mime,width,height}=imageHeader(bytes);
  checkImageDimensions(width,height);
  const name=path.basename(originalName).replace(/[\x00-\x1f\x7f]/g,"").slice(0,140);
  if (mime==="image/png" ? !/\.png$/i.test(name) : !/\.jpe?g$/i.test(name)) throw new Error("图片名称与真实格式不一致");
  const image=nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error("图片无法解码");
  const size=image.getSize();
  checkImageDimensions(size.width,size.height);
  const clean=mime==="image/png" ? image.toPNG() : image.toJPEG(94);
  if (!clean.length || clean.length>MAX_IMAGE_BYTES) throw new Error("处理后的单张图片不得超过 3 MiB，请裁剪图片后重试");
  const meta:ImageMeta={id:randomUUID().replace(/-/g,""),name,mime,size:clean.length,...size,
    sha256:createHash("sha256").update(clean).digest("hex")};
  return {meta,bytes:clean};
}

export async function readSelectedImage(file:string) {
  const info=await lstat(file);
  if (!info.isFile() || !info.size || info.size>MAX_SOURCE_BYTES) throw new Error("请选择不超过 10 MiB 的本地图片文件");
  const handle=await open(file,"r");
  try {
    const buffer=Buffer.alloc(info.size+1);
    const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
    if (bytesRead!==info.size) throw new Error("图片在读取时发生变化");
    return {...decodeImage(buffer.subarray(0,bytesRead),path.basename(file)),originalSize:bytesRead};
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
