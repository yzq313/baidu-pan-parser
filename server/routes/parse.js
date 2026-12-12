/**
 * 解析路由：分享链接 -> 文件列表 / 下载直链
 */
import express from 'express';
import {
  db,
  addLog,
  getAccountCookie,
  markAccountUsed,
  pickAccountFor,
  pickAccountExcluding,
  setAccountStatus,
  updateAccountTransferCount,
  getAccount,
  addTransferLog,
} from '../db.js';
import { BaiduError } from '../baidu/client.js';
import { createDirectLink, createDirectLinksBatch, resolveShare, isVerificationRequired } from '../baidu/parser.js';
import { transferAndGetLinks } from '../baidu/transfer.js';
import { consumeCard, logCardReject, clientIp, fingerprintOf, assertFileSize } from '../cards.js';

const router = express.Router();

function logUpstreamFailure(err, accountId) {
  if (!err.upstream) return;
  console.warn('[baidu-parse-failed]', JSON.stringify({
    ...err.upstream, accountId: accountId ?? null, code: err.code, errno: err.errno ?? null,
  }));
}

/** 仅跳过本地无法解密的账号；收到百度拒绝后不自动换号。 */
async function withAccountFailover(req, run, purpose = null) {
  const explicitId = req.body?.account_id ? Number(req.body.account_id) : null;
  const tried = new Set();
  for (let guard = 0; guard < 20; guard++) {
    const row = explicitId ? pickAccountFor(purpose, explicitId) : pickAccountExcluding([...tried], purpose);
    if (!row) break;
    const cookie = getAccountCookie(row.id);
    if (!cookie) {
      tried.add(row.id);
      if (explicitId) break;
      continue;
    }
    try {
      return await run(row, cookie);
    } catch (err) {
      err.accountRow = row;
      if (isVerificationRequired(err)) setAccountStatus(row.id, 'verify_required', err.message);
      throw err;
    }
  }
  throw new BaiduError('没有可用的百度账号，请在后台检查账号角色、登录状态和待验证状态', {
    code: 'NO_ACCOUNT', status: 400,
  });
}

/** 解析记录的公共请求上下文 */
function logContext(req, row) {
  return {
    ip: clientIp(req),
    fingerprint: fingerprintOf(req),
    card_mask: req.card?.card_mask || '',
    account_name: row ? (row.username || row.name || '') : '',
  };
}

/** 从请求体提取子目录浏览上下文（文件夹逐层浏览用） */
function dirContext(body) {
  const { dir = '', shareid = '', uk = '', seckey = '' } = body || {};
  return dir ? { dir, shareid: String(shareid || ''), uk: String(uk || ''), seckey: String(seckey || '') } : {};
}

/** POST /api/parse/list  解析分享链接，列出文件 */
router.post('/list', async (req, res) => {
  const { url, password = '' } = req.body || {};
  try {
    if (!url) return res.status(400).json({ ok: false, message: '请输入分享链接' });

    const { share, row } = await withAccountFailover(req, async (row, cookie) => {
      const share = await resolveShare(cookie, url, password, { ...dirContext(req.body), uaType: row.ua_type });
      markAccountUsed(row.id);
      setAccountStatus(row.id, 'ok', 'Cookie 有效');
      const firstFile = share.files.find((f) => !f.isDir) || share.files[0];
      addLog({
        surl: share.surl,
        account_id: row.id,
        ok: true,
        event_kind: 'browse',
        message: `列出 ${share.files.length} 个文件`,
        ...logContext(req, row),
        file_name: firstFile?.name || '',
        file_size: firstFile?.size || 0,
      });
      return { share, row };
    }, 'browse');

    res.json({
      ok: true,
      message: '解析成功',
      data: {
        surl: share.surl,
        password: share.password,
        dir: share.dir || '',
        shareid: share.shareid,
        uk: share.uk,
        seckey: share.seckey,
        account: { id: row.id, name: row.name },
        files: share.files,
      },
    });
  } catch (err) {
    handleError(res, err, {
      surl: '',
      accountId: err.accountRow?.id || null,
      context: logContext(req, err.accountRow || null),
    });
  }
});

/** POST /api/parse/link  生成下载直链 */
router.post('/link', async (req, res) => {
  const { url, password = '', fs_id } = req.body || {};
  try {
    if (!url) return res.status(400).json({ ok: false, message: '请输入分享链接' });

    const { result, row, usage } = await withAccountFailover(req, async (row, cookie) => {
      const result = await createDirectLink(cookie, url, password, fs_id, {
        // 卡密文件大小限制：生成直链前校验
        validateFile: (file) => {
          if (req.card) assertFileSize(req.card, file.size);
        },
      }, { ...dirContext(req.body), uaType: row.ua_type });
      markAccountUsed(row.id);
      setAccountStatus(row.id, 'ok', 'Cookie 有效');
      const usage = db.transaction(() => {
        const usage = req.card ? consumeCard(req.card, { ip: clientIp(req), fingerprint: fingerprintOf(req) }) : null;
        addLog({
          surl: result.surl,
          account_id: row.id,
          ok: true,
          event_kind: 'link',
          message: `生成直链：${result.file.name}`,
          ...logContext(req, row),
          file_name: result.file.name,
          file_size: result.size || result.file.size || 0,
        });
        return usage;
      })();
      return { result, row, usage };
    }, 'download');

    res.json({
      ok: true,
      message: '直链生成成功',
      data: {
        surl: result.surl,
        password: result.password,
        file: result.file,
        size: result.size,
        dlink: result.dlink,
        account: { id: row.id, name: row.name },
        usage,
        expireHint: '百度直链通常在 8 小时左右有效，期间可直接用于下载工具',
      },
    });
  } catch (err) {
    handleError(res, err, {
      surl: '',
      accountId: err.accountRow?.id || null,
      context: logContext(req, err.accountRow || null),
    });
  }
});

/** POST /api/parse/batch  批量生成直链 */
router.post('/batch', async (req, res) => {
  const { url, password = '', fs_ids = [] } = req.body || {};
  try {
    if (!url) return res.status(400).json({ ok: false, message: '请输入分享链接' });

    const { results, row } = await withAccountFailover(req, async (row, cookie) => {
      const browseCtx = { ...dirContext(req.body), uaType: row.ua_type };

      // 目标文件：未传 fs_ids 时取当前目录全部文件（批量接口只处理文件，忽略文件夹）
      let fsIds = (fs_ids || []).map(String);
      if (!fsIds.length) {
        const share0 = await resolveShare(cookie, url, password, browseCtx);
        fsIds = share0.files.filter((f) => !f.isDir).map((f) => f.fsId);
        if (!fsIds.length) {
          return { results: [], row };
        }
      }

      const batch = await createDirectLinksBatch(cookie, url, password, fsIds, {
        // 卡密文件大小限制：生成直链前校验
        validateFile: (file) => {
          if (req.card) assertFileSize(req.card, file.size);
        },
        onFailure: (err) => logUpstreamFailure(err, row.id),
      }, browseCtx);

      const ctx = logContext(req, row);
      db.transaction(() => {
        for (const r of batch.results) {
          if (r.ok) {
            if (req.card) consumeCard(req.card, { ip: ctx.ip, fingerprint: ctx.fingerprint });
            addLog({
              surl: batch.surl,
              account_id: row.id,
              ok: true,
              event_kind: 'link',
              message: `批量生成直链：${r.name}`,
              ...ctx,
              file_name: r.name,
              file_size: r.size || 0,
            });
          } else {
            addLog({
              surl: batch.surl,
              account_id: row.id,
              ok: false,
              message: `批量生成直链失败：${r.name || `fs_id=${r.fsId}`} — ${r.message}`,
              ...ctx,
              file_name: r.name || '',
              file_size: 0,
            });
          }
        }
      })();
      return { results: batch.results, row };
    }, 'download');

    if (!results.length) {
      return res.json({ ok: true, message: '当前目录没有可生成直链的文件', data: [] });
    }
    const okCount = results.filter((r) => r.ok).length;
    res.json({ ok: true, message: `批量解析完成（${okCount}/${results.length}）`, data: results });
  } catch (err) {
    handleError(res, err, {
      context: logContext(req, err.accountRow || null),
    });
  }
});

/** POST /api/parse/vip  VIP 转存解析（需要会员账号 + 有效卡密） */
router.post('/vip', async (req, res) => {
  const { url, password = '', action = 'link', fs_id, ...bodyCtx } = req.body || {};
  if (!url) return res.status(400).json({ ok: false, message: '请提供分享链接' });

  const fp = fingerprintOf(req);
  const ip = clientIp(req);

  try {
    // VIP 浏览阶段复用普通解析的文件列表接口，只读取目录，不转存或生成直链。
    if (action === 'list') {
      const { share, row } = await withAccountFailover(req, async (row, cookie) => {
        const share = await resolveShare(cookie, url, password, { ...dirContext(bodyCtx), uaType: row.ua_type });
        markAccountUsed(row.id);
        setAccountStatus(row.id, 'ok', 'Cookie 有效');
        return { share, row };
      }, 'browse');
      return res.json({ ok: true, message: 'VIP 文件列表读取成功', data: {
        surl: share.surl, password: share.password, dir: share.dir || '',
        shareid: share.shareid, uk: share.uk, seckey: share.seckey,
        account: { id: row.id, name: row.name }, files: share.files,
      }});
    }
    if (!fs_id) return res.status(400).json({ ok: false, message: '请先选择要生成直链的文件' });
    // 1. 卡密会话已由 requireCard 中间件校验（req.card），额度在解析成功后统一扣减

    // 2. 选择 VIP 账号（需要会员且今日转存次数 < 100）
    const vipAccount = pickAccountFor('download'); // download 角色的账号通常是会员
    if (!vipAccount) {
      logCardReject(req.card?.id ?? null, 'VIP：暂无可用会员账号', req);
      return res.status(400).json({ ok: false, message: '暂无可用会员账号' });
    }

    if (!vipAccount.vip_type || vipAccount.vip_type < 1) {
      logCardReject(req.card?.id ?? null, 'VIP：所选账号非会员', req);
      return res.status(400).json({ ok: false, message: '该账号不是会员账号' });
    }

    // 检查今日转存限额（跨天重置）
    const transferLimitPerDay = 100; // 可配置
    const today = new Date().toISOString().split('T')[0];
    const lastTransferDate = vipAccount.last_transfer_at ? new Date(vipAccount.last_transfer_at).toISOString().split('T')[0] : null;
    const transferCount = lastTransferDate === today ? (vipAccount.transfer_count || 0) : 0;
    
    if (transferCount >= transferLimitPerDay) {
      logCardReject(req.card?.id ?? null, 'VIP：会员账号今日转存已达上限', req);
      return res.status(429).json({
        ok: false,
        message: `会员账号今日转存已达上限（${transferLimitPerDay}），请明天再试`,
      });
    }

    const cookie = getAccountCookie(vipAccount.id);
    if (!cookie) {
      logCardReject(req.card?.id ?? null, 'VIP：账号 Cookie 解密失败', req);
      return res.status(400).json({ ok: false, message: '账号 Cookie 解密失败' });
    }

    // 3. VIP 完整链路：wxlist（复用普通解析格式）-> 转存会员网盘 -> pcs/file 直链
    const { surl, results: linkResults } = await transferAndGetLinks(cookie, url, password || '', { fsIds: [String(fs_id)], shareCtx: dirContext(bodyCtx) }).catch((err) => {
      if (isVerificationRequired(err)) setAccountStatus(vipAccount.id, 'verify_required', err.message);
      err.accountRow = vipAccount;
      throw err;
    });

    // 4. 记录转存日志
    for (const link of linkResults) {
      addTransferLog({
        account_id: vipAccount.id,
        share_surl: surl,
        share_fs_id: link.fsId || '',
        target_fs_id: link.toFsId || '',
        dlink: link.dlink,
        status: link.ok ? 'completed' : 'failed',
        error_msg: link.ok ? '' : link.message,
      });
    }

    // 5. 更新转存计数
    updateAccountTransferCount(vipAccount.id);
    markAccountUsed(vipAccount.id);

    const successful = linkResults.filter((l) => l.ok && l.dlink);
    const okCount = successful.length;
    if (!okCount) {
      const failure = linkResults[0];
      const message = failure?.message || '不限速直链生成失败';
      addLog({ surl, account_id: vipAccount.id, ok: false, errno: failure?.errno ?? null,
        message: `VIP 转存失败：${message}`, ...logContext(req, vipAccount) });
      return res.status(502).json({ ok: false, code: 'VIP_LINK_FAILED', message });
    }
    const usage = db.transaction(() => {
      const usage = req.card ? consumeCard(req.card, { ip, fingerprint: fp }) : null;
      for (const link of successful) {
        addLog({ surl, account_id: vipAccount.id, ok: true, event_kind: 'link',
          message: `VIP 生成直链：${link.name}`, ...logContext(req, vipAccount),
          file_name: link.name, file_size: link.size });
      }
      return usage;
    })();

    res.json({
      ok: true,
      message: `VIP 转存生成 ${okCount} 个不限速直链`,
      data: successful,
      ...(usage ? { usage } : {}),
    });
  } catch (err) {
    handleError(res, err, {
      surl: url,
      context: { ip, fingerprint: fp, card_mask: req.card?.mask || '' },
    });
  }
});

function handleError(res, err, meta) {
  const status = err instanceof BaiduError ? err.status : 500;
  const code = err instanceof BaiduError ? err.code : 'INTERNAL_ERROR';

  const accountId = meta.accountId ?? err.accountRow?.id ?? null;
  logUpstreamFailure(err, accountId);
  if (accountId && isVerificationRequired(err) && !err.accountRow) {
    setAccountStatus(accountId, 'verify_required', err.message);
  }

  addLog({
    surl: meta.surl || '',
    account_id: accountId,
    ok: false,
    errno: err.errno ?? null,
    message: err.message,
    ...(meta.context || {}),
  });
  res.status(status).json({ ok: false, code, message: err.message, errno: err.errno ?? null });
}

export default router;
