/**
 * 百度网盘会话客户端
 * 负责携带账号 Cookie 访问 pan.baidu.com 的各个内部接口。
 *
 * 风控缓解：
 *  - 控制面请求（解析/签名/直链获取）全局节流，默认最小间隔 2 秒（BP_MIN_INTERVAL_MS 可调）
 *  - 可选 http(s) 代理（BP_PROXY），只用于控制面；下载直链直连，不拖慢 SVIP 全速
 */
import axios from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';

export const UA_PAN = 'netdisk';
export const UA_SIGN = 'netdisk;pan.baidu.com';
export const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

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

/** 控制面请求最小间隔（毫秒），BP_MIN_INTERVAL_MS 可调，0 为关闭 */
const MIN_INTERVAL_MS = Math.max(0, Number(process.env.BP_MIN_INTERVAL_MS ?? 2000));

let gateLast = 0;
let gateChain = Promise.resolve();

/** 串行节流门：保证所有控制面请求之间至少间隔 MIN_INTERVAL_MS */
function throttleGate() {
  const task = gateChain.then(async () => {
    const wait = gateLast + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    gateLast = Date.now();
  });
  gateChain = task.catch(() => {});
  return task;
}

/** BP_PROXY：http(s) 代理地址（如 http://user:pass@host:port），仅控制面使用 */
const PROXY_URL = String(process.env.BP_PROXY || '').trim();
let sharedProxyAgent = null;
let proxyInitDone = false;

function getProxyAgent() {
  if (!PROXY_URL) return null;
  if (proxyInitDone) return sharedProxyAgent;
  proxyInitDone = true;
  try {
    sharedProxyAgent = new HttpsProxyAgent(PROXY_URL);
    console.log(`百度控制面请求走代理：${PROXY_URL.replace(/\/\/[^@]*@/, '//***@')}`);
  } catch (err) {
    sharedProxyAgent = null;
    console.warn(`BP_PROXY 无效，已忽略代理：${err.message}`);
  }
  return sharedProxyAgent;
}

/**
 * 用账号 Cookie 构建一个 axios 实例
 * @param {string} cookie 原始 Cookie 字符串
 * @param {object} opts { throttle=true 全局节流, proxy=true 走 BP_PROXY 代理 }
 *   下载直链拉流应传 { throttle: false, proxy: false }（dlink 下载不限流不绕道）
 */
export function createClient(cookie, opts = {}) {
  const { throttle = true, proxy = true } = opts;
  const inst = axios.create({
    timeout: 20000,
    headers: {
      Cookie: cookie,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'X-Requested-With': 'XMLHttpRequest',
    },
    // 不自动跟随重定向，便于查看 Location
    maxRedirects: 5,
    validateStatus: () => true,
  });

  const agent = proxy ? getProxyAgent() : null;
  if (agent) {
    inst.defaults.httpsAgent = agent;
    inst.defaults.httpAgent = agent;
    inst.defaults.proxy = false; // 统一走 agent，避免 axios 内置 proxy 二次处理
  }

  if (throttle && MIN_INTERVAL_MS > 0) {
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
