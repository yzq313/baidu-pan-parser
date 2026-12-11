/**
 * 百度网盘会话客户端
 * 负责携带账号 Cookie 访问 pan.baidu.com 的各个内部接口。
 *
 * 风控缓解：
 *  - 控制面请求（解析/签名/直链获取）全局节流，默认最小间隔 2 秒（BP_MIN_INTERVAL_MS 可调）
 *  - 可选 http(s)/socks5 代理（后台设置或 BP_PROXY 环境变量），只用于控制面；下载直链直连
 *  - 代理配置支持运行时热切换（后台修改设置后立即生效，无需重启）
 */
import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';

/** UA 定义：按平台与来源分类 */
export const UA_PAN = 'netdisk';
export const UA_SIGN = 'netdisk;pan.baidu.com';
export const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
export const UA_DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 BaiduPan/9.0.0';
export const UA_ANDROID =
  'Mozilla/5.0 (Linux; Android 12; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36 baidupan/9.0.0';
export const UA_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 baidupan/9.0.0';

/**
 * 根据 ua_type 获取对应的 User-Agent 字符串
 * @param {string} uaType - 'browser'|'desktop'|'android'|'ios'
 * @returns {string} User-Agent 字符串
 */
export function getUaByType(uaType) {
  switch (String(uaType).toLowerCase().trim()) {
    case 'desktop':
      return UA_DESKTOP;
    case 'android':
      return UA_ANDROID;
    case 'ios':
      return UA_IOS;
    case 'browser':
    default:
      return UA_BROWSER;
  }
}

export const APP_ID = '250528';
export const PAN_HOST = 'https://pan.baidu.com';

export class BaiduError extends Error {
  constructor(message, { errno = null, code = 'BAIDU_ERROR', status = 400 } = {}) {
    super(message);
    this.name = 'BaiduError';
    this.errno = errno;
    this.code = code;
    this.status = status;
  }
}

/** errno -> 人类可读文案 */
export const ERRNO_MAP = {
  0: '成功',
  2: '参数错误：分享链接格式不正确或分享码前缀缺失',
  3: '分享链接已失效或不存在',
  '-6': '分享已取消或已被分享者删除',
  '-9': '分享需要验证，请检查提取码是否正确',
  '-130': '账号未登录或 Cookie 无效，请更新该账号的 Cookie',
  '-20': '触发百度验证码，请更换账号或稍后重试',
  9019: '账号触发安全验证，请重新登录并更新 Cookie',
  40: '请求过于频繁，已被风控，请稍后再试',
};

export function describeErrno(errno) {
  if (errno === undefined || errno === null) return '未知错误';
  return ERRNO_MAP[errno] || `百度接口返回错误码 errno=${errno}`;
}

/* ---------------- 风控缓解：全局节流 + 可选代理 ---------------- */

/** 控制面请求最小间隔（毫秒）：优先读 settings.throttle_ms，降级 BP_MIN_INTERVAL_MS 环境变量，默认 5 秒 */
const ENV_THROTTLE_MS = Number(process.env.BP_MIN_INTERVAL_MS ?? -1);

function _getThrottleInterval() {
  // 环境变量显式设置时优先
  if (ENV_THROTTLE_MS >= 0) return ENV_THROTTLE_MS;
  try {
    if (_dbModule) {
      const s = _dbModule.getSettings();
      const v = Number(s.throttle_ms);
      if (!Number.isNaN(v) && v >= 0) return v;
    }
  } catch { /* db 未就绪时忽略 */ }
  return 5000; // 默认 5 秒
}

let gateLast = 0;
let gateChain = Promise.resolve();

/** 串行节流门：保证所有控制面请求之间至少间隔 getThrottleMs() 毫秒 */
function throttleGate() {
  const intervalMs = _getThrottleInterval();
  if (intervalMs <= 0) return Promise.resolve();
  const task = gateChain.then(async () => {
    const wait = gateLast + _getThrottleInterval() - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    gateLast = Date.now();
  });
  gateChain = task.catch(() => {});
  return task;
}

/**
 * 代理状态（运行时可热切换）
 *  优先级：BP_PROXY 环境变量 > 后台数据库配置
 *  每次 createClient 被调用时读取最新配置，代理对象按 URL 缓存避免重复创建
 */
const ENV_PROXY = String(process.env.BP_PROXY || '').trim();
const _agentCache = new Map(); // url -> agent 实例

/** 根据代理 URL 获取（或复用缓存的）代理 agent */
function buildAgent(url) {
  if (!url) return null;
  if (_agentCache.has(url)) return _agentCache.get(url);
  try {
    const agent = url.startsWith('socks')
      ? new SocksProxyAgent(url)
      : new HttpsProxyAgent(url);
    _agentCache.set(url, agent);
    return agent;
  } catch (err) {
    console.warn(`代理 URL 无效，已忽略：${err.message}`);
    return null;
  }
}

/**
 * 获取当前生效的代理 URL。
 *  - BP_PROXY 环境变量优先（部署脚本设置的不受后台干扰）
 *  - 否则读数据库 settings（proxy_url + proxy_enabled）
 *  - 返回空字符串表示不走代理
 */
export function getActiveProxyUrl() {
  if (ENV_PROXY) return ENV_PROXY;
  try {
    const dbMod = _dbModule;
    if (!dbMod) return '';
    const s = dbMod.getSettings();
    if (s.proxy_enabled === '1' && s.proxy_url) return s.proxy_url.trim();
  } catch { /* db 未就绪时忽略 */ }
  return '';
}

/** @deprecated 保留别名，内部直接用 getActiveProxyUrl */
function getActiveProxyUrlSync() {
  return getActiveProxyUrl();
}

/**
 * 获取当前生效的节流间隔（毫秒）
 *  - BP_MIN_INTERVAL_MS 环境变量优先
 *  - 否则读数据库 settings（throttle_ms）
 *  - 默认 5000ms
 */
export function getThrottleMs() {
  return _getThrottleInterval();
}

/** db 模块引用（由 server/index.js 在启动时注入，避免循环依赖） */
let _dbModule = null;
export function injectDbModule(mod) { _dbModule = mod; }

/** 测试代理连通性：返回出口 IP 归属地信息与延迟；出错时抛 BaiduError */
export async function testProxy(proxyUrl) {
  const url = String(proxyUrl || '').trim();
  if (!url) throw new BaiduError('请先填写代理地址', { code: 'PROXY_EMPTY', status: 400 });
  const started = Date.now();
  const inst = axios.create({ timeout: 12000, validateStatus: () => true });
  const agent = buildAgent(url);
  if (agent) {
    inst.defaults.httpsAgent = agent;
    inst.defaults.httpAgent = agent;
    inst.defaults.proxy = false;
  }
  try {
    // ip-api 免费接口（http），返回归属国家/运营商/经纬度
    const res = await inst.get('http://ip-api.com/json/?lang=zh-CN&fields=status,country,countryCode,regionName,city,isp,query');
    const latency = Date.now() - started;
    const d = res.data || {};
    if (d.status !== 'success') throw new BaiduError(`代理返回异常：${d.message || JSON.stringify(d)}`, { code: 'PROXY_BAD_RESPONSE', status: 502 });
    return {
      ok: true,
      latency_ms: latency,
      exit_ip: d.query || '',
      country: d.country || '',
      country_code: d.countryCode || '',
      region: d.regionName || '',
      city: d.city || '',
      isp: d.isp || '',
      is_cn: d.countryCode === 'CN',
    };
  } catch (err) {
    if (err instanceof BaiduError) throw err;
    throw new BaiduError(`代理连接失败：${err.message}`, { code: 'PROXY_UNREACHABLE', status: 502 });
  }
}

/**
 * 用账号 Cookie 构建一个 axios 实例
 * @param {string} cookie 原始 Cookie 字符串
 * @param {object} opts { throttle=true 全局节流, proxy=true 走代理, uaType='browser' UA 类型 }
 *   下载直链拉流应传 { throttle: false, proxy: false }（dlink 下载不限流不绕道）
 */
export function createClient(cookie, opts = {}) {
  const { throttle = true, proxy = true, uaType = 'browser' } = opts;
  const userAgent = getUaByType(uaType);
  const inst = axios.create({
    timeout: 20000,
    headers: {
      Cookie: cookie,
      'User-Agent': userAgent,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'X-Requested-With': 'XMLHttpRequest',
    },
    maxRedirects: 5,
    validateStatus: () => true,
  });

  if (proxy) {
    const proxyUrl = getActiveProxyUrlSync();
    const agent = buildAgent(proxyUrl);
    if (agent) {
      inst.defaults.httpsAgent = agent;
      inst.defaults.httpAgent = agent;
      inst.defaults.proxy = false;
    }
  }

  if (throttle && _getThrottleInterval() > 0) {
    inst.interceptors.request.use(async (config) => {
      await throttleGate();
      return config;
    });
  }

  return inst;
}

/** 统一的 JSON 响应解析 */
export async function readJson(response, context) {
  const text = response.data;
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    if (response.status >= 500) {
      throw new BaiduError(`${context} 失败：百度服务端返回 ${response.status}`, {
        code: 'UPSTREAM_HTTP_ERROR',
        status: 502,
      });
    }
    throw new BaiduError(`${context} 失败：返回内容不是合法 JSON（可能被重定向到登录/验证页面）`, {
      code: 'UPSTREAM_NOT_JSON',
      status: 502,
    });
  }
}
