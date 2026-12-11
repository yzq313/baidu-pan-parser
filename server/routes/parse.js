/**
 * 解析路由：分享链接 -> 文件列表 / 下载直链
 */
import express from 'express';
import {
  addLog,
  getAccountCookie,
  markAccountUsed,
  pickAccountFor,
  pickAccountExcluding,
  setAccountEnabled,
  setAccountStatus,
  updateAccountTransferCount,
  getAccount,
  addTransferLog,
} from '../db.js';
import { getCardById } from '../cards.js';
import { BaiduError } from '../baidu/client.js';
import { createDirectLink, createDirectLinksBatch, resolveShare } from '../baidu/parser.js';
import { transferShare, getUnlimitedDownloadLinksBatch } from '../baidu/transfer.js';
import { consumeCard, logCardReject, clientIp, fingerprintOf, assertFileSize } from '../cards.js';

const router = express.Router();

/**
 * 账号级故障：Cookie 失效、安全验证风控、触发验证码——
 * 出现这类错误时自动停用当前账号并切换下一个，避免用户请求直接失败
 */
function isAccountFault(err) {
  return err instanceof BaiduError && [-130, -6, 9019, -20, 40].includes(err.errno);
}

/**
 * 带账号故障切换的执行器：
 *   - 账号级故障 → 自动停用该账号，切换下一个可用账号重试（对用户透明）
 *   - 显式指定 account_id 时尊重选择：失败直接抛错，不自动停用/切换
 *   - 全部账号故障后抛最后一个错误（并说明已自动停用）
 * @param {object} req 请求（读取 body.account_id）
 * @param {'browse'|'download'|null} purpose 用途：browse=文件列表 / download=下载直链（角色过滤）
 * @param {(row, cookie) => Promise<any>} run 实际解析逻辑，成功即返回（内部完成响应）
 */
async function withAccountFailover(req, run, purpose = null) {
  const explicitId = req.body?.account_id ? Number(req.body.account_id) : null;
  const tried = new Set();
  let disabledCount = 0;
  let lastError = null;

  for (let guard = 0; guard < 20; guard++) {
    const row = explicitId
      ? (tried.has(explicitId) ? null : pickAccountFor(purpose, explicitId))
      : pickAccountExcluding([...tried], purpose);
    if (!row) break;

    const cookie = getAccountCookie(row.id);
    if (!cookie) {
      tried.add(row.id);
      lastError = new BaiduError(`账号 #${row.id} 的 Cookie 无法解密，请重新添加`, {
        code: 'COOKIE_DECRYPT_FAILED',
        status: 400,
      });
      continue;
    }

    try {
      return await run(row, cookie);
    } catch (err) {
      err.accountRow = row;
      lastError = err;
      if (explicitId) throw err;
      if (isAccountFault(err)) {
        setAccountEnabled(row.id, false);
        setAccountStatus(row.id, 'error', `解析失败自动停用：${err.message}`);
        tried.add(row.id);
        disabledCount++;
        continue;
      }
      throw err;
    }
  }

  if (lastError && disabledCount > 0) {
    lastError.message = `${lastError.message}（故障账号已自动停用，共 ${disabledCount} 个；${
      explicitId ? '' : '可后台「批量启用」重新启用或更新 Cookie'
    }）`;
  }
  throw lastError || new BaiduError('没有可用的百度账号，请在后台添加或启用账号', {
    code: 'NO_ACCOUNT',
    status: 400,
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
      addLog({
        surl: result.surl,
        account_id: row.id,
        ok: true,
        message: `生成直链：${result.file.name}`,
        ...logContext(req, row),
        file_name: result.file.name,
        file_size: result.size || result.file.size || 0,
      });

      // 直链生成成功才消耗卡密额度
      let usage = null;
      if (req.card) {
        usage = consumeCard(req.card, { ip: clientIp(req), fingerprint: fingerprintOf(req) });
      }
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
      }, browseCtx);

      const ctx = logContext(req, row);
      for (const r of batch.results) {
        if (r.ok) {
          addLog({
            surl: batch.surl,
            account_id: row.id,
            ok: true,
            message: `批量生成直链：${r.name}`,
            ...ctx,
            file_name: r.name,
            file_size: r.size || 0,
          });
          // 每个成功生成的直链消耗一次额度
          if (req.card) {
            consumeCard(req.card, { ip: clientIp(req), fingerprint: fingerprintOf(req) });
          }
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
  const { url, password } = req.body || {};
  if (!url) return res.status(400).json({ ok: false, message: '请提供分享链接' });

  const fp = fingerprintOf(req);
  const ip = clientIp(req);

  try {
    // 1. 验证卡密
    const cardRes = consumeCard(req, 1);
    if (!cardRes.ok) {
      logCardReject(fp, 'parse_vip', url);
      return res.status(400).json(cardRes);
    }

    // 2. 选择 VIP 账号（需要会员且今日转存次数 < 100）
    const vipAccount = pickAccountFor('download'); // download 角色的账号通常是会员
    if (!vipAccount) {
      logCardReject(fp, 'parse_vip', url);
      return res.status(400).json({ ok: false, message: '暂无可用会员账号' });
    }

    if (!vipAccount.vip_type || vipAccount.vip_type < 1) {
      logCardReject(fp, 'parse_vip', url);
      return res.status(400).json({ ok: false, message: '该账号不是会员账号' });
    }

    // 检查今日转存限额（跨天重置）
    const transferLimitPerDay = 100; // 可配置
    const today = new Date().toISOString().split('T')[0];
    const lastTransferDate = vipAccount.last_transfer_at ? new Date(vipAccount.last_transfer_at).toISOString().split('T')[0] : null;
    const transferCount = lastTransferDate === today ? (vipAccount.transfer_count || 0) : 0;
    
    if (transferCount >= transferLimitPerDay) {
      logCardReject(fp, 'parse_vip', url);
      return res.status(429).json({
        ok: false,
        message: `会员账号今日转存已达上限（${transferLimitPerDay}），请明天再试`,
      });
    }

    const cookie = getAccountCookie(vipAccount.id);
    if (!cookie) {
      logCardReject(fp, 'parse_vip', url);
      return res.status(400).json({ ok: false, message: '账号 Cookie 解密失败' });
    }

    // 3. 转存分享
    const transferResult = await transferShare(cookie, url, password || '');
    if (!transferResult.ok) throw new BaiduError(transferResult.message);

    // 4. 批量生成不限速直链（优化版）
    const transferredFsIds = transferResult.transferredFiles.map((f) => f.fs_id);
    const links = await getUnlimitedDownloadLinksBatch(cookie, transferredFsIds);
    
    // 映射链接结果
    const linkResults = transferResult.transferredFiles.map((file, idx) => {
      const linkData = links[idx] || {};
      return {
        name: file.filename,
        size: file.size,
        fsId: file.fs_id,
        dlink: linkData.dlink || '',
        ok: !!linkData.dlink,
        message: linkData.message || (linkData.dlink ? '获取成功' : '获取直链失败'),
      };
    });

    // 5. 记录转存日志
    for (const link of linkResults) {
      addTransferLog({
        account_id: vipAccount.id,
        share_surl: transferResult.surl,
        share_fs_id: '', // 原始文件 fs_id
        target_fs_id: link.fsId,
        dlink: link.dlink,
        status: link.ok ? 'completed' : 'failed',
        error_msg: link.ok ? '' : link.message,
      });
    }

    // 6. 更新转存计数
    updateAccountTransferCount(vipAccount.id);
    markAccountUsed(vipAccount.id);

    // 7. 记录解析日志
    const okCount = linkResults.filter((l) => l.ok).length;
    addLog({
      surl: transferResult.surl,
      account_id: vipAccount.id,
      ok: true,
      message: `VIP 转存成功（${okCount}/${linkResults.length}）`,
      ip,
      fingerprint: fp,
      card_mask: req.card?.mask || '',
      account_name: vipAccount.name,
    });

    // 获取卡密最新状态用于前端展示
    const freshCard = req.card ? getCardById(req.card.id) : null;
    const usage = freshCard ? {
      usedCount: freshCard.used_count,
      usedPoints: freshCard.used_points,
      totalUses: freshCard.point_value,
      maxPoints: freshCard.point_value,
    } : null;

    res.json({
      ok: true,
      message: `VIP 转存生成 ${okCount} 个不限速直链`,
      data: linkResults.filter((l) => l.ok),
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

  // 账号级故障（Cookie 失效 / 触发验证）标记为异常，便于前端提示
  if (meta.accountId) {
    const accountErrors = ['SHARE_LIST_FAILED', 'SIGN_FAILED', 'SHAREDOWNLOAD_FAILED', 'SIGN_INVALID'];
    if (accountErrors.includes(code) || [9019, -20].includes(err.errno)) {
      setAccountStatus(meta.accountId, 'error', err.message);
    }
  }

  addLog({
    surl: meta.surl || '',
    account_id: meta.accountId || null,
    ok: false,
    errno: err.errno ?? null,
    message: err.message,
    ...(meta.context || {}),
  });
  res.status(status).json({ ok: false, code, message: err.message, errno: err.errno ?? null });
}

export default router;
