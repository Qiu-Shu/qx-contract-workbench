import { createHash } from 'node:crypto';

export interface Tariff {
  maxInputTokens: number; maxOutputTokens: number; inputRate: number; outputRate: number;
  cacheReadRate: number; cacheWriteRate: number;
}
export interface PlatformOptions extends Tariff {
  model: string; endpoint: string; apiKey: string; rateVersion: string;
  maxRequestBytes: number; maxCharge: number; timeoutMs: number;
}
export type Usage = {input: number; output: number; cacheRead: number; cacheWrite: number};
export class GatewayError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) { super(code); this.status=status; this.code=code; }
}
export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) {
    throw new GatewayError(400, 'INVALID_REQUEST_ID');
  }
  return value.toLowerCase();
}
export function integer(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}
export function validateOptions(p: PlatformOptions) {
  const url = new URL(p.endpoint);
  const loopback = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' &&
    ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && url.pathname === '/v1/messages';
  if ((!loopback && url.href !== 'https://api.deepseek.com/anthropic/v1/messages') ||
      url.search || url.hash || url.username || url.password || !p.apiKey || /[\r\n]/.test(p.apiKey) ||
      !/^[\w.-]{1,120}$/.test(p.model) || !/^[\w.-]{1,64}$/.test(p.rateVersion) ||
      !integer(p.timeoutMs, 100, 300000) || !integer(p.maxRequestBytes, 1, 8_000_000) ||
      !integer(p.maxCharge, 1, Number.MAX_SAFE_INTEGER) || !integer(p.maxInputTokens, 1, 10_000_000) ||
      !integer(p.maxOutputTokens, 1, 1_000_000) ||
      ![p.inputRate,p.outputRate,p.cacheReadRate,p.cacheWriteRate].every(n=>integer(n, 1, 1_000_000))) {
    throw new Error('Invalid platform tariff or upstream');
  }
  // The pinned Harness production catalog declares a full 1,048,576-token context.
  // A byte cutoff alone cannot certify the token count including tools and provider framing.
  if (!loopback && (!['deepseek-flash','deepseek-v4-pro'].includes(p.model) || p.maxInputTokens<1_048_576)) {
    throw new Error('Unverified model or input billing ceiling');
  }
  return Object.freeze({...p});
}
export function settings(env: NodeJS.ProcessEnv) {
  if (env.PLATFORM_MODEL_ENABLED !== '1') return;
  return validateOptions({model:env.PLATFORM_MODEL || '', rateVersion:env.PLATFORM_RATE_VERSION || '',
    endpoint:env.PLATFORM_ENDPOINT || 'https://api.deepseek.com/anthropic/v1/messages', apiKey:env.PLATFORM_API_KEY || '',
    maxRequestBytes:Number(env.PLATFORM_MAX_REQUEST_BYTES), maxInputTokens:Number(env.PLATFORM_MAX_INPUT_TOKENS),
    maxOutputTokens:Number(env.PLATFORM_MAX_OUTPUT_TOKENS), maxCharge:Number(env.PLATFORM_MAX_CHARGE),
    inputRate:Number(env.PLATFORM_INPUT_RATE), outputRate:Number(env.PLATFORM_OUTPUT_RATE),
    cacheReadRate:Number(env.PLATFORM_CACHE_READ_RATE), cacheWriteRate:Number(env.PLATFORM_CACHE_WRITE_RATE),
    timeoutMs:Number(env.PLATFORM_TIMEOUT_MS)});
}
export function price(t: Tariff, usage: Usage) {
  if (!Object.values(usage).every(n=>integer(n,0,10_000_000)) || usage.output > t.maxOutputTokens ||
      usage.input+usage.cacheRead+usage.cacheWrite > t.maxInputTokens) throw new GatewayError(409, 'USAGE_OUTSIDE_TARIFF');
  return usage.input*t.inputRate+usage.cacheRead*t.cacheReadRate+usage.cacheWrite*t.cacheWriteRate+usage.output*t.outputRate;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if (value && typeof value==='object') return '{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value);
}
type Obj = Record<string,any>;
export function object(v: unknown): v is Obj { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function validBlock(block: unknown): boolean {
  if (!object(block)) return false;
  switch (block.type) {
    case 'text': return typeof block.text==='string';
    case 'thinking': return typeof block.thinking==='string';
    case 'tool_use': return typeof block.name==='string' && typeof block.id==='string' && object(block.input);
    case 'tool_result': return typeof block.tool_use_id==='string' && (typeof block.content==='string' ||
      (Array.isArray(block.content) && block.content.every((b:unknown)=>object(b) && b.type==='text' && typeof b.text==='string')));
    case 'tool_addition': case 'tool_removal': return object(block.tool) && block.tool.type==='tool_reference' && typeof block.tool.name==='string';
    default: return false;
  }
}
export function prepare(body: unknown, p: PlatformOptions) {
  if (!object(body) || !Object.keys(body).every(k=>['model','stream','messages','max_tokens','system','thinking','tools',
    'output_config','temperature','stop_sequences'].includes(k)) || body.model!==p.model || body.stream!==true ||
      !integer(body.max_tokens,1,p.maxOutputTokens) || !Array.isArray(body.messages) || !body.messages.length ||
      !body.messages.every((m:unknown)=>object(m) && ['user','assistant','system'].includes(m.role) &&
        (typeof m.content==='string' || (Array.isArray(m.content) && m.content.every(validBlock)))) ||
      (body.system!==undefined && typeof body.system!=='string') ||
      (body.tools!==undefined && (!Array.isArray(body.tools)||!body.tools.every((t:unknown)=>object(t) && typeof t.name==='string' &&
        object(t.input_schema) && Object.keys(t).every(k=>['name','description','input_schema','defer_loading'].includes(k)))))) {
    throw new GatewayError(400,'UNSUPPORTED_MODEL_REQUEST');
  }
  const wire = canonical(body);
  if (Buffer.byteLength(wire)>p.maxRequestBytes) throw new GatewayError(413,'REQUEST_TOO_LARGE');
  // Reserve the model's entire verified input context, irrespective of tokenization or hidden framing.
  const reserve=p.maxInputTokens*Math.max(p.inputRate,p.cacheReadRate,p.cacheWriteRate)+body.max_tokens*p.outputRate;
  if (reserve>p.maxCharge) throw new GatewayError(400,'MAXIMUM_CHARGE_EXCEEDED');
  const tariff:Tariff={maxInputTokens:p.maxInputTokens,maxOutputTokens:body.max_tokens,inputRate:p.inputRate,
    outputRate:p.outputRate,cacheReadRate:p.cacheReadRate,cacheWriteRate:p.cacheWriteRate};
  return {wire,digest:createHash('sha256').update(wire).digest('hex'),reserve,tariff};
}

