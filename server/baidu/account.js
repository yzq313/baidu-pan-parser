/**
 * 账号状态检测：读取网盘接口信息，校验 Cookie 是否有效并获取账号信息。
 * 失败时给出具体原因：登录失效 / 安全验证风控 / 缺少 STOKEN / 网络错误；
 * 有效时附带会员状态（非会员账号下载会被百度限速）。
 */
import { PAN_HOST, UA_BROWSER, UA_PAN, createClient, readJson, BaiduError } from './client.js';

const HEADERS = {
  'User-Agent': UA_BROWSER,
  Referer: `${PAN_HOST}/disk/main`,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'X-Requested-With': 'XMLHttpRequest',
  'Cache-Control': 'no-cache',
};
const SHARE_RISK_ERRNOS = [-130, -20, 9019, 40];

/** 会员状态文案：百度对非会员账号下载会限速 */
const VIP_TEXT = {
  0: '普通用户（非会员，下载会限速）',
  1: '普通会员',
  2: '超级会员（下载全速）',
};

/**
 * 归纳分享接口探测结果：null = 探测通过（到达业务层）或未探测
 * 策略：只把「身份失效 / 风控类」errno 判为失败，其余（2/3/-9 等业务码）都算通过——
 * 因为它们说明请求已穿过登录与风控层，Cookie 具备解析能力。
 */
function diagnoseShareProbe(shareProbe) {
  if (!shareProbe) return null;
  const { errno, message } = shareProbe;
  if (errno === -130) {
    return '分享接口被风控（-130/mis_105）：账号信息接口正常，但解析分享会失败。请在浏览器登录 pan.baidu.com 完成安全验证后更新 Cookie';
  }
  if (errno === -6) {
    return '登录已失效：分享接口返回身份验证失败（-6），BDUSS 已过期或无效，请重新登录并更新 Cookie';
  }
  if ([-20, 9019, 40].includes(errno)) {
    return `触发百度安全验证（errno=${errno}）：请在浏览器登录 pan.baidu.com 完成验证，之后更新本账号 Cookie`;
  }
  // 无 errno 且带异常消息（非 JSON 响应 / 重定向到验证页等）：真实解析同样会失败
  if ((errno === null || errno === undefined) && message) {
    return `分享接口异常：${message}`;
  }
  return null;
}

/** 根据各接口返回的错误码归纳出具体失败原因 */
function diagnose(diag) {
  const { template, loginInfo, files, network } = diag;
  const errtypes = [template?.errtype, loginInfo?.errtype].filter(Boolean);
  const riskErrno = [template?.errno, loginInfo?.errno, files?.errno].find(
    (n) => SHARE_RISK_ERRNOS.includes(n)
  );

  // 1) 安全验证风控（mis_105 等）
  if (errtypes.length || riskErrno !== undefined) {
    const tag = errtypes[0] || `errno=${riskErrno}`;
    return `触发百度安全验证（${tag}）：请在浏览器登录 pan.baidu.com 完成验证，之后更新本账号 Cookie`;
  }

  // 2) 身份验证失败 -6：BDUSS 无效或过期
  if (template?.errno === -6 || loginInfo?.errno === -6 || files?.errno === -6) {
    return '登录已失效：百度返回身份验证失败（-6），BDUSS 已过期或无效，请重新登录并更新 Cookie';
  }

  // 3) 账号信息接口被重定向到登录页：登录态不成立
  if (template?.notJson) {
    return '登录已失效：百度把请求重定向到了登录页，Cookie 已失效，请重新登录并复制完整 Cookie';
  }

  // 4) 接口有响应但明确报错
  if (template?.errno !== null && template?.errno !== undefined && template?.errno !== 0) {
    return `登录已失效：账号信息接口返回 errno=${template.errno}，BDUSS 可能已过期，请重新登录并更新 Cookie`;
  }

  // 5) 网络问题
  if (network) {
    return `网络请求失败（${network}）：本机无法连接 pan.baidu.com，请检查网络后重试`;
  }

  return 'Cookie 无效或已过期：百度未返回任何账号信息，请重新登录后复制完整 Cookie';
}

/**
 * 校验 Cookie 并获取账号概况
 * @returns {{ok:boolean, message:string, data?:object}}
 */
export async function checkAccount(cookie) {
  if (!cookie || !/BDUSS=/.test(cookie)) {
    return { ok: false, message: 'Cookie 缺少 BDUSS 字段，请从已登录的 pan.baidu.com 复制完整 Cookie' };
  }
  const hasStoken = /STOKEN=/.test(cookie);

  const client = createClient(cookie);
  const diag = { template: null, loginInfo: null, quota: null, files: null, shareProbe: null, network: null };
  const info = { uid: '', avatar: '', bdstoken: '', vipType: 0, username: '' };
  let quota = { total: 0, used: 0 };
  let alive = false;

  // 捕获网络层错误（axios），BaiduError 属于业务解析错误单独记录
  const netErr = (e) => {
    if (e instanceof BaiduError) return false;
    diag.network = e.code || e.message;
    return true;
  };

  try {
    // 1) 模板变量：当前网页端最稳定的账号信息来源
    //    返回 username / uk(用户ID) / bdstoken / loginstate
    try {
      const fields = ['username', 'loginstate', 'uk', 'bdstoken', 'is_vip', 'is_svip', 'is_evip'];
      const r = await client.get(`${PAN_HOST}/api/gettemplatevariable`, {
        params: {
          channel: 'chunlei',
          web: 1,
          app_id: '250528',
          clienttype: 0,
          fields: JSON.stringify(fields),
        },
        headers: HEADERS,
      });
      const d = await readJson(r, '账号信息查询');
      diag.template = { errno: d?.errno ?? null, errtype: String(d?.errtype || '') };
      if (d && d.errno === 0 && d.result) {
        const u = d.result;
        info.username = String(u.username || '');
        info.uid = String(u.uk || '');
        info.bdstoken = String(u.bdstoken || '');
        info.vipType = u.is_svip || u.is_evip ? 2 : u.is_vip ? 1 : 0;
        if (Number(u.loginstate) === 1) alive = true;
      }
    } catch (e) {
      if (e instanceof BaiduError && e.code === 'UPSTREAM_NOT_JSON') {
        diag.template = { notJson: true, errno: null, errtype: '' };
      } else if (!netErr(e)) {
        diag.template = { errno: e?.errno ?? null, errtype: '' };
      }
    }

    // 2) loginInfo：补充头像及更完整的用户信息（部分账号会返回空 HTML，属正常）
    try {
      const r = await client.get(`${PAN_HOST}/api/loginInfo`, {
        params: { clienttype: 0, app_id: '250528', web: 1 },
        headers: HEADERS,
      });
      const d = await readJson(r, '账号信息查询');
      diag.loginInfo = { errno: d?.errno ?? null, errtype: String(d?.errtype || '') };
      if (d && d.errno === 0 && d.user) {
        info.username = info.username || String(d.user.username || d.user.uname || d.user.loginname || d.user.nickname || '');
        info.uid = info.uid || String(d.user.uid || d.user.user_id || '');
        info.avatar = String(d.user.portrait || '');
        info.bdstoken = info.bdstoken || String(d.user.bdstoken || '');
        info.vipType = info.vipType || Number(d.user.vipType || 0);
      }
    } catch {
      // loginInfo 失败不致命
    }

    // 3) 存储配额：/api/quota
    try {
      const r = await client.get(`${PAN_HOST}/api/quota`, {
        params: { checkfree: 1, checkexpire: 1, checkflow: 1, web: 1 },
        headers: HEADERS,
      });
      const d = await readJson(r, '配额查询');
      diag.quota = { errno: d?.errno ?? null };
      if (d && d.errno === 0 && d.total) {
        quota = { total: Number(d.total || 0), used: Number(d.used || 0) };
      }
    } catch {
      // ignore
    }

    // 4) 兜底：能否读取网盘文件接口（未登录会返回 -6 或重定向）
    try {
      const r = await client.get(`${PAN_HOST}/api/filemetas`, {
        params: { target: '/', dlink: 0, web: 1 },
        headers: HEADERS,
      });
      const d = await readJson(r, '账号连通性检测');
      diag.files = { errno: d?.errno ?? null };
      if (d && (d.errno === 0 || d.list)) alive = true;
    } catch {
      // ignore
    }

    // 5) 分享接口探测：与真实解析同款 wxlist 请求。
    //    账号信息接口正常 ≠ 分享接口可用（-130 风控只拦分享链路），
    //    用一个必然「业务层报错」的假分享码探测：只要 errno 不是 -6/-130 等身份/风控类，
    //    就说明请求穿过了登录与风控层，Cookie 具备解析能力。
    try {
      const body = new URLSearchParams({
        shorturl: 'probe0000000',
        dir: '',
        root: 1,
        pwd: '',
        page: 1,
        num: 1,
        web: 1,
      }).toString();
      const r = await client.post(
        `${PAN_HOST}/share/wxlist?channel=weixin&version=2.2.2&clienttype=25&web=1`,
        body,
        {
          headers: {
            'User-Agent': UA_PAN,
            Referer: `${PAN_HOST}/disk/home`,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'X-Requested-With': 'XMLHttpRequest',
            'Cache-Control': 'no-cache',
          },
        },
      );
      const d = await readJson(r, '分享接口探测');
      const errno = d?.errno;
      // 业务层码（3=分享不存在 / -9=需要提取码 / 2=参数错误）说明已穿过登录与风控层
      const passed = [3, -9, 2].includes(errno) ? 'business-ok' : null;
      diag.shareProbe = passed
        ? { errno: 0, probe: passed }
        : { errno: errno ?? null, errtype: String(d?.errtype || '') };
    } catch (e) {
      if (e instanceof BaiduError) {
        diag.shareProbe = { errno: e.errno ?? null, message: e.message };
      } else if (!netErr(e)) {
        diag.shareProbe = { errno: null, message: e.message };
      }
    }

    if (!alive && !info.uid && !quota.total) {
      return { ok: false, message: diagnose(diag), data: null };
    }

    // 分享接口探测明确失败（-130 风控 / -6 身份失效等）：解析链路必然不可用，直接判失败
    const shareDiag = diagnoseShareProbe(diag.shareProbe);
    if (shareDiag) {
      return { ok: false, message: shareDiag, data: null };
    }

    let message = `Cookie 有效 · ${VIP_TEXT[info.vipType] || VIP_TEXT[0]}`;
    if (!hasStoken) {
      message += '；Cookie 缺少 STOKEN，解析分享文件时可能报未登录';
    }
    if (diag.shareProbe?.probe === 'business-ok') {
      message += ' · 分享接口探测通过';
    }

    return {
      ok: true,
      message,
      data: {
        uid: info.uid,
        avatar: info.avatar,
        bdstoken: info.bdstoken,
        vipType: info.vipType,
        username: info.username,
        quotaTotal: quota.total,
        quotaUsed: quota.used,
      },
    };
  } catch (err) {
    return { ok: false, message: `检测失败：${err.message}` };
  }
}
