import { createHash } from "node:crypto";

export const MAX_IMAGES = 4;
export const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
export const MAX_TURN_SOURCE_BYTES = 80 * 1024 * 1024;
export const MAX_SOURCE_PIXELS = 64_000_000;
export const MAX_SOURCE_SIDE = 32768;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_TURN_IMAGE_BYTES = 6 * 1024 * 1024;
export const MAX_CONTEXT_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_VISION_CONTEXT_BYTES = Math.ceil(MAX_CONTEXT_IMAGE_BYTES/3)*4 + 2*1024*1024;
export const MAX_VISION_EVENT_CHARS = Math.ceil(MAX_TURN_IMAGE_BYTES/3)*4 + 1024*1024;
export const MAX_PIXELS = 16_000_000;
export const MAX_SIDE = 8192;
export const DEFAULT_IMAGE_PROMPT = "请识别这条消息所附图片中的内容，并说明可见细节。";
export type ImageMime = "image/png" | "image/jpeg";
export type VisionState = "supported" | "unsupported" | "unknown";
export type ImageMeta = { id: string; name: string; mime: ImageMime; size: number; width: number; height: number; sha256: string };
export type ImagePromptFile = { uri: string; name: string };
export type VisionSendMode = "allow" | "trusted" | "ask";
export type VisionSettings = { mode: VisionSendMode; trustedOrigins: string[] };

export function parseVisionSettings(value: unknown): VisionSettings {
  const {mode, trustedOrigins} = (value ?? {}) as Partial<VisionSettings>;
  if (mode !== "allow" && mode !== "trusted" && mode !== "ask") throw new Error("无效的图片发送策略");
  if (!Array.isArray(trustedOrigins) || trustedOrigins.length > 50) throw new Error("最多配置 50 个受信任的模型连接");
  const origins = trustedOrigins.map(item => {
    if (typeof item !== "string" || item.length > 512) throw new Error("无效的模型连接地址");
    const url = new URL(item.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        (url.pathname !== "/" && url.pathname !== "")) throw new Error("请输入 HTTP(S) 模型站点地址，例如 https://model.example.com");
    return url.origin;
  });
  return {mode, trustedOrigins:[...new Set(origins)]};
}

export function confirmVisionSend(settings: VisionSettings, endpoint: URL) {
  if (settings.mode === "allow") return false;
  if (settings.mode === "ask") return true;
  return !settings.trustedOrigins.includes(endpoint.origin);
}

export function fittedImageSize(width: number, height: number, scale = 1) {
  const factor = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height))) * scale;
  return {width: Math.max(1, Math.floor(width * factor)), height: Math.max(1, Math.floor(height * factor))};
}

export function imageDataUri(uri: unknown) {
  if (typeof uri !== "string" || uri.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 24) return;
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);
  if (!match || match[2].length % 4 !== 0) return;
  const bytes = match[2].length / 4 * 3 - (match[2].endsWith("==") ? 2 : match[2].endsWith("=") ? 1 : 0);
  if (bytes > MAX_IMAGE_BYTES) return;
  return { mime: match[1] as ImageMime, data: match[2], bytes };
}

export function imageHeader(data: Buffer): {mime: ImageMime; width: number; height: number} {
  if (data.length >= 33 && data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
      data.readUInt32BE(8) === 13 && data.toString("ascii",12,16) === "IHDR") {
    let offset = 8;
    let pixels = false;
    while (offset + 12 <= data.length) {
      const size = data.readUInt32BE(offset);
      const end = offset + size + 12;
      if (end > data.length) break;
      const chunk = data.toString("ascii", offset + 4, offset + 8);
      if (chunk === "acTL") throw new Error("仅支持静态 PNG 和 JPEG 图片");
      if (chunk === "IDAT" && size) pixels = true;
      if (chunk === "IEND" && size === 0 && end === data.length && pixels) {
        return {mime:"image/png", width:data.readUInt32BE(16), height:data.readUInt32BE(20)};
      }
      offset = end;
    }
    throw new Error("PNG 图片不完整或已损坏");
  }
  if (data.length >= 8 && data.readUInt16BE(0) === 0xffd8 && data.readUInt16BE(data.length-2) === 0xffd9) {
    for (let i=2; i+9<=data.length && data[i]===0xff;) {
      while (data[i]===0xff) i++;
      const marker=data[i++];
      if (marker===0xda || marker===0xd9 || i+2>data.length) break;
      const length=data.readUInt16BE(i);
      if (length<2 || i+length>data.length) break;
      if ([0xc0,0xc1,0xc2,0xc3].includes(marker) && length>=8) {
        return {mime:"image/jpeg",width:data.readUInt16BE(i+5),height:data.readUInt16BE(i+3)};
      }
      i+=length;
    }
    throw new Error("JPEG 图片不完整或已损坏");
  }
  throw new Error("仅支持有效的 PNG、JPEG 和 JPG 图片");
}

export function checkImageDimensions(width: number, height: number) {
  if (!width || !height || width>MAX_SIDE || height>MAX_SIDE || width*height>MAX_PIXELS) throw new Error("图片宽高或像素数超限");
}

export async function ollamaVision(baseUrl: string, model: string, request:typeof fetch=fetch): Promise<VisionState> {
  try {
    const base = new URL(baseUrl);
    base.pathname = base.pathname.replace(/\/+$/,"").replace(/\/v1$/,"") + "/api/show";
    const response = await request(base, {method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({model}), redirect:"error", signal:AbortSignal.timeout(5000)});
    if (!response.ok) return "unknown";
    const value = await response.json() as {capabilities?:unknown};
    const caps=value.capabilities;
    if (!Array.isArray(caps) || !caps.length || caps.some(cap=>typeof cap!=="string" || !cap.trim())) return "unknown";
    if (caps.includes("vision")) return "supported";
    return caps.includes("completion") ? "unsupported" : "unknown";
  } catch { return "unknown"; }
}

export function visionIdentity(connection: object, profile: object) {
  return createHash("sha256").update(JSON.stringify([connection,profile])).digest("hex");
}
