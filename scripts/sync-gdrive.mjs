#!/usr/bin/env node
/**
 * Chloe Growth Hub — Automated One-Way Sync to Google Drive
 *
 * Updates 5 pre-created Google Drive files in-place (preserving File IDs,
 * sharing links, and user quota ownership) using a Google Service Account.
 *
 * Usage:
 *   GDRIVE_SA_KEY='<service-account-json>' node scripts/sync-gdrive.mjs
 *   node scripts/sync-gdrive.mjs --generate-summary <output-path.md>
 *   node scripts/sync-gdrive.mjs --dry-run
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readUtf8(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function formatWeight(w) {
  if (w == null) return '—';
  return Number(w).toFixed(3).replace(/0$/, '');
}

/**
 * Inject the latest data/chloe_records.json into index.html's EMBEDDED_CHLOE_DATA block
 * in memory (without mutating the repo working copy) so the offline HTML mirror on
 * Google Drive is always 100% synced even after phone web-app commits.
 */
function buildSyncedIndexHtml(rawHtml, rawJsonStr) {
  const startMarker = '/* CHLOE_DATA_START */';
  const endMarker = '/* CHLOE_DATA_END */';
  const iStart = rawHtml.indexOf(startMarker);
  const iEnd = rawHtml.indexOf(endMarker);
  if (iStart === -1 || iEnd === -1) {
    return rawHtml;
  }
  const trimmed = rawJsonStr.trim();
  const indented = trimmed
    .split('\n')
    .map((line, idx) => (idx === 0 ? line : '    ' + line))
    .join('\n');
  const replacement = `${startMarker}\n    const EMBEDDED_CHLOE_DATA = ${indented};\n    ${endMarker}`;
  return rawHtml.slice(0, iStart) + replacement + rawHtml.slice(iEnd + endMarker.length);
}

/**
 * Generate a clean, Gemini-App-friendly Markdown brief directly from chloe_records.json
 * so mobile Gemini can read the latest live metrics effortlessly from a single Google Doc.
 */
function buildGeminiSummaryMarkdown(data) {
  const p = data.profile || {};
  const measurements = Array.isArray(data.measurements) ? data.measurements : [];
  const logs = Array.isArray(data.daily_logs) ? data.daily_logs : [];
  const vaccines = Array.isArray(data.vaccines) ? data.vaccines : [];
  const milestones = Array.isArray(data.milestones) ? data.milestones : [];
  const nutrition = data.nutrition || {};
  const summary = data.summary || {};

  const weightRecs = measurements.filter((m) => m.raw_weight_kg != null && !m.exclude_from_trend);
  const netWeightRecs = weightRecs.filter((m) => m.estimated_net_weight_kg != null);
  const latestW = netWeightRecs[netWeightRecs.length - 1] || weightRecs[weightRecs.length - 1] || null;
  const heightRecs = measurements.filter((m) => m.raw_height_cm != null);
  const latestH = heightRecs[heightRecs.length - 1] || null;

  const nakedCount = measurements.filter((m) => m.raw_weight_kg != null && m.is_naked === true).length;
  const clothedCount = measurements.filter((m) => m.raw_weight_kg != null && m.is_naked === false).length;

  const netKg = latestW?.estimated_net_weight_kg ?? summary.latest_estimated_net_weight_kg ?? 6.0;
  const milkMin = Math.round(netKg * 120);
  const milkMax = Math.round(netKg * 150);
  const latestMilk = nutrition.daily_intake?.latest_total_ml ?? 850;
  const digestionPhase =
    nutrition.digestion_status?.current_phase ||
    summary.digestion_status ||
    '觀察中';

  const nowHkt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());

  const lines = [];
  lines.push(`# 駱清嵐（Chloe Lok）最新成長狀態摘要（Gemini 即時參考版）`);
  lines.push('');
  lines.push(`> **自動同步時間（HKT）**：${nowHkt}`);
  lines.push(`> **數據最後更新日**：${data.meta?.last_updated || '—'} ｜ **資料來源**：GitHub \`chloe-growth-hub/data/chloe_records.json\`（單一真相來源）`);
  lines.push(`> **聲明**：本文件由系統自動從主資料庫同步生成，僅供家庭育兒紀錄與覆診參考，不可取代註冊兒科醫生臨床診斷。`);
  lines.push('');

  lines.push(`## 1. 基本檔案與最新核心指標`);
  lines.push(`- **姓名 / 性別**：${p.name_zh || '駱清嵐'}（${p.name_en || 'Chloe Lok'}），${p.sex_zh || '女嬰'}`);
  lines.push(`- **出生日期**：${p.birth_date || '2026-08-26'}（日齡採 1-indexed，出生日為 D1；${p.birth_hospital || '香港中文大學醫院'}）`);
  lines.push(`- **出生純裸重**：${p.birth_weight_kg ?? 3.12} kg`);
  if (latestW) {
    const rangeTxt =
      latestW.net_weight_range_kg && latestW.net_weight_range_kg[0] !== latestW.net_weight_range_kg[1]
        ? `（區間 ${latestW.net_weight_range_kg[0].toFixed(2)}–${latestW.net_weight_range_kg[1].toFixed(2)} kg）`
        : '';
    lines.push(
      `- **最新體重（${latestW.date}・D${latestW.day_age}）**：實測 **${formatWeight(latestW.raw_weight_kg)} kg**（${latestW.weight_condition_zh || latestW.weight_condition || '—'}）→ 推算淨重 **${formatWeight(latestW.estimated_net_weight_kg)} kg** ${rangeTxt}`
    );
  }
  if (latestH) {
    lines.push(
      `- **最新身長（${latestH.date}・D${latestH.day_age}）**：實測 **${latestH.raw_height_cm.toFixed(1)} cm** → 推算健康院量床 **${(latestH.calibrated_height_cm ?? latestH.raw_height_cm).toFixed(1)} cm**（家用拉尺存 +1.7 cm 正偏差）`
    );
  }
  lines.push(`- **最新奶量基準（依推算淨重 ${netKg.toFixed(2)} kg）**：目標 **${milkMin}–${milkMax} mL/日**（120–150 mL/kg/日）；近期紀錄日總奶量 **${latestMilk} mL/日**（${nutrition.daily_intake?.schedule_description || '150×5 + 100×1'}）；重濕尿片底線 **≥5–6 片/日**`);
  lines.push(`- **現用奶粉與紅線**：${nutrition.current_formula?.brand || 'HiPP 喜寶雙益有機嬰兒配方奶粉 1 號'}（800g），${nutrition.current_formula?.mixing_method || '45°C 溫水先水後平匙沖調'}；**${nutrition.stage_2_rule?.strict_prohibition || '未滿 6 個月（2027-02-26）嚴禁轉 2 號奶粉'}**`);
  lines.push(`- **目前消化狀態**：**${digestionPhase}**`);
  lines.push(`- **總體重紀錄筆數**：${nakedCount + clothedCount} 筆（純裸重 ${nakedCount} 筆 ／ 連衣非裸重 ${clothedCount} 筆）`);
  lines.push('');

  if (summary.yuegege_29d_naked_stats) {
    const yg = summary.yuegege_29d_naked_stats;
    lines.push(`## 2. 階段增重基準摘要`);
    lines.push(`- **月格格 29 日純裸重段（${yg.start_date} 至 ${yg.end_date}）**：${yg.start_kg.toFixed(2)} kg → ${yg.end_kg.toFixed(2)} kg，${yg.intervals} 個間隔淨增 **+${yg.net_gain_g} g**（日均 **${yg.avg_gain_g_per_day} g/日**，連續 ${yg.positive_growth_intervals}/${yg.intervals} 日零跌磅正增長）。`);
    lines.push(`- **官方健康院雙錨點段（2026-10-12 D48 → 2026-10-28 D64）**：4.582 kg → 5.19 kg，16 日純裸重淨增 **+608 g（38.0 g/日）**。`);
    lines.push('');
  }

  lines.push(`## 3. 最近 12 筆體格測量紀錄（由新至舊）`);
  const recentM = [...measurements].reverse().slice(0, 12);
  for (const m of recentM) {
    const wTxt =
      m.raw_weight_kg != null
        ? `實測 ${formatWeight(m.raw_weight_kg)} kg` +
          (m.estimated_net_weight_kg != null ? `（淨重 ${formatWeight(m.estimated_net_weight_kg)} kg）` : '') +
          `｜${m.is_naked ? '純裸重' : '連衣/非裸重'}：${m.weight_condition_zh || m.weight_condition || '—'}`
        : '無體重';
    const hTxt =
      m.raw_height_cm != null
        ? `｜身長 ${m.raw_height_cm.toFixed(1)} cm（量床推算 ${(m.calibrated_height_cm ?? m.raw_height_cm).toFixed(1)} cm）`
        : '';
    const noteTxt = m.notes ? `｜備註：${m.notes}` : '';
    lines.push(`- **${m.date}（D${m.day_age}）**：${wTxt}${hTxt}${noteTxt}`);
  }
  lines.push('');

  lines.push(`## 4. 最近 8 筆日常與消化日誌（由新至舊）`);
  const STOOL_TEXTURE_ZH = {
    none: '無排便',
    hard: '硬粒',
    formed: '成形',
    soft: '黃軟',
    watery: '稀水',
  };
  const recentLogs = [...logs].reverse().slice(0, 8);
  for (const l of recentLogs) {
    const milkTxt = l.milk_ml != null ? `奶量 ${l.milk_ml} mL｜` : '';
    const texZh = l.stool_texture ? STOOL_TEXTURE_ZH[l.stool_texture] || l.stool_texture : null;
    const structuredTag =
      l.stool_count != null || texZh
        ? `[${l.stool_count != null ? `${l.stool_count} 次` : '—'}${texZh ? `・${texZh}` : ''}] `
        : '';
    lines.push(`- **${l.date}（D${l.day_age}）** [${l.category || '日常'}]：${milkTxt}便便：${structuredTag}${l.stool || '—'}｜${l.notes || ''}`);
  }
  lines.push('');

  const pendingVac = vaccines.filter((v) => v.status !== 'completed');
  const doneVac = vaccines.filter((v) => v.status === 'completed');
  lines.push(`## 5. 疫苗接種進度（已完成 ${doneVac.length} ／ 總共 ${vaccines.length}）`);
  lines.push(`### 待接種疫苗`);
  for (const v of pendingVac) {
    lines.push(`- [ ] **${v.target_date}**｜${v.name}（${v.dose}）— ${v.provider}${v.notes ? `（${v.notes}）` : ''}`);
  }
  lines.push(`### 已完成疫苗`);
  for (const v of doneVac) {
    lines.push(`- [x] **${v.completed_date || v.target_date}**｜${v.name}（${v.dose}）— ${v.provider}`);
  }
  lines.push('');

  const pendingMs = milestones.filter((m) => m.status !== 'completed');
  const doneMs = milestones.filter((m) => m.status === 'completed');
  lines.push(`## 6. 成長里程碑與重要日期（已完成 ${doneMs.length} ／ 總共 ${milestones.length}）`);
  lines.push(`### 已完成`);
  for (const m of doneMs) {
    lines.push(`- [x] **${m.completed_date || m.target_date}**｜${m.title}${m.notes ? ` — ${m.notes}` : ''}`);
  }
  lines.push(`### 待辦與未來節點`);
  for (const m of pendingMs) {
    lines.push(`- [ ] **${m.target_date}**｜${m.title}${m.notes ? ` — ${m.notes}` : ''}`);
  }
  lines.push('');

  lines.push(`## 7. 兒科誤差校準與安全紅線（Gemini 回答時必守）`);
  lines.push(`- **體重扣減**：秋冬連衣＋背心＋尿片預扣 **250–350 g（預設 300 g）**；輕便連衣＋尿片預扣 **150–250 g（預設 200 g）**；奶量目標 **120–150 mL/kg/日** 必須以**推算淨重**計算。`);
  lines.push(`- **身長校準**：家用拉尺較健康院量床偏高約 **+1.7 cm**（\`推算量床 = 拉尺 - 1.7 cm\`）。`);
  lines.push(`- **消化／便秘居家禁忌**：切勿溝稀奶粉；嚴禁自行使用開塞露、通便藥、開奶茶、七星茶、蜂蜜或棉花棒刺激肛門。`);
  lines.push(`- **即時求醫紅旗**：發燒 ≥38.0°C、噴射性或黃綠色嘔吐、血便／灰白陶土色便、排便痛哭或持續羊屎硬便、居家觀察 5–7 日無改善、奶量急跌 >30%、重濕尿片 <5–6 片/日、腹脹硬實或異常嗜睡／尖聲哭鬧。`);
  lines.push(`- **居家安全**：未獨坐前維持 45° 半躺扶坐；彈彈椅只放平地每次限 15–20 分鐘不當睡床；Tummy Time 小鴨爬樓梯保持距手 35–40 cm 全程監護；夜間仰睡清空床面防 SIDS。`);
  lines.push('');

  return lines.join('\n');
}

async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/drive',
    aud: tokenUri,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${unsigned}.${signature}`;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Failed to obtain Google OAuth access token (HTTP ${res.status}): ${errText}`);
  }
  const json = await res.json();
  if (!json.access_token) {
    throw new Error('Google OAuth token response missing access_token');
  }
  return json.access_token;
}

async function updateDriveFileMedia(accessToken, fileId, contentUtf8, contentType, fallbackContentType = null) {
  const url = `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&supportsAllDrives=true`;
  const body = Buffer.from(contentUtf8, 'utf8');

  let res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': contentType,
      'Content-Length': String(body.length),
    },
    body,
  });

  if (!res.ok && fallbackContentType) {
    console.warn(`  [warn] ${contentType} returned HTTP ${res.status}, retrying with ${fallbackContentType}...`);
    res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': fallbackContentType,
        'Content-Length': String(body.length),
      },
      body,
    });
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }

  const updated = await res.json();
  return { bytes: body.length, id: updated.id, name: updated.name, mimeType: updated.mimeType };
}

async function main() {
  const args = process.argv.slice(2);
  const rawJsonStr = readUtf8('data/chloe_records.json');
  const data = JSON.parse(rawJsonStr);

  // Mode 1: Generate Gemini summary markdown file locally
  const genIdx = args.indexOf('--generate-summary');
  if (genIdx !== -1) {
    const outPath = args[genIdx + 1];
    if (!outPath) throw new Error('Missing output path after --generate-summary');
    const summaryMd = buildGeminiSummaryMarkdown(data);
    fs.writeFileSync(outPath, summaryMd, 'utf8');
    console.log(`Generated Gemini summary at ${outPath} (${Buffer.byteLength(summaryMd, 'utf8')} bytes)`);
    return;
  }

  const syncMap = JSON.parse(readUtf8('data/gdrive_sync_map.json'));
  const rawHtml = readUtf8('index.html');
  const syncedHtml = buildSyncedIndexHtml(rawHtml, rawJsonStr);
  const profileMd = readUtf8('docs/pediatric_profile.md');
  const timelineMd = readUtf8('docs/milestones_timeline.md');
  const geminiSummaryMd = buildGeminiSummaryMarkdown(data);

  const targets = [
    {
      key: 'gemini_summary_doc',
      label: 'Chloe_Latest_Status_For_Gemini (Google Doc)',
      fileId: syncMap.files?.gemini_summary_doc?.id,
      content: geminiSummaryMd,
      contentType: 'text/markdown; charset=utf-8',
      fallbackContentType: 'text/plain; charset=utf-8',
    },
    {
      key: 'chloe_records_json',
      label: 'chloe_records.json',
      fileId: syncMap.files?.chloe_records_json?.id,
      content: rawJsonStr,
      contentType: 'application/json; charset=utf-8',
    },
    {
      key: 'index_html',
      label: 'index.html (synced embedded JSON)',
      fileId: syncMap.files?.index_html?.id,
      content: syncedHtml,
      contentType: 'text/html; charset=utf-8',
    },
    {
      key: 'pediatric_profile_md',
      label: 'pediatric_profile.md',
      fileId: syncMap.files?.pediatric_profile_md?.id,
      content: profileMd,
      contentType: 'text/markdown; charset=utf-8',
    },
    {
      key: 'milestones_timeline_md',
      label: 'milestones_timeline.md',
      fileId: syncMap.files?.milestones_timeline_md?.id,
      content: timelineMd,
      contentType: 'text/markdown; charset=utf-8',
    },
  ];

  // Mode 2: Dry run validation
  if (args.includes('--dry-run')) {
    console.log('Dry-run check passed. Prepared payloads:');
    for (const t of targets) {
      if (!t.fileId) throw new Error(`Missing fileId in data/gdrive_sync_map.json for ${t.key}`);
      console.log(`  - ${t.label} -> ${t.fileId} (${Buffer.byteLength(t.content, 'utf8')} bytes)`);
    }
    return;
  }

  // Mode 3: Live sync to Google Drive
  const saRaw = (process.env.GDRIVE_SA_KEY || '').trim();
  if (!saRaw) {
    throw new Error('Missing environment variable GDRIVE_SA_KEY (Google Service Account JSON).');
  }
  const sa = JSON.parse(saRaw);
  if (!sa.client_email || !sa.private_key) {
    throw new Error('GDRIVE_SA_KEY is missing client_email or private_key.');
  }

  console.log(`Authenticating with Google Drive API as ${sa.client_email}...`);
  const accessToken = await getAccessToken(sa);
  console.log('OAuth2 access token acquired.');

  let failed = 0;
  for (const t of targets) {
    if (!t.fileId) {
      console.error(`❌ Skipping ${t.label}: missing fileId in data/gdrive_sync_map.json`);
      failed++;
      continue;
    }
    try {
      const result = await updateDriveFileMedia(
        accessToken,
        t.fileId,
        t.content,
        t.contentType,
        t.fallbackContentType || null
      );
      console.log(`✅ Updated ${t.label} (${result.id}) — ${result.bytes} bytes [${result.mimeType}]`);
    } catch (err) {
      console.error(`❌ Failed to update ${t.label} (${t.fileId}): ${err.message}`);
      failed++;
    }
  }

  if (failed > 0) {
    process.exitCode = 1;
    throw new Error(`${failed} file(s) failed to sync to Google Drive.`);
  }
  console.log('🎉 All 5 Chloe Growth Hub files synced to Google Drive successfully!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
