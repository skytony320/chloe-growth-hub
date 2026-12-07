function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder('utf-8').decode(bytes);
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

function ghHeaders(token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'chloe-growth-hub-pages',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

const FILE_PATH = 'data/chloe_records.json';

export async function onRequestGet({ env }) {
  const repo = env.GITHUB_REPO || 'skytony320/chloe-growth-hub';
  const url = `https://api.github.com/repos/${repo}/contents/${FILE_PATH}?ref=main&t=${Date.now()}`;

  const res = await fetch(url, { headers: ghHeaders(env.GITHUB_TOKEN) });
  if (!res.ok) {
    return jsonResp({ error: `無法由 GitHub 讀取數據（HTTP ${res.status}）` }, res.status);
  }
  const file = await res.json();
  const records = JSON.parse(base64ToUtf8(file.content));
  return jsonResp({ records, sha: file.sha });
}

export async function onRequestPost({ request, env }) {
  const expectedPin = (env.FAMILY_PIN || '').trim();
  const providedPin = (request.headers.get('X-Family-Pin') || '').trim();

  if (!expectedPin || providedPin !== expectedPin) {
    return jsonResp({ error: '家庭寫入密碼不正確' }, 401);
  }

  if (!env.GITHUB_TOKEN) {
    return jsonResp({ error: '伺服器未設定 GITHUB_TOKEN' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ error: '無效的 JSON 請求' }, 400);
  }

  const { records, sha, message } = body || {};
  if (!records?.profile || !Array.isArray(records?.measurements)) {
    return jsonResp({ error: '資料格式不完整，已拒絕寫入' }, 400);
  }

  const repo = env.GITHUB_REPO || 'skytony320/chloe-growth-hub';
  const url = `https://api.github.com/repos/${repo}/contents/${FILE_PATH}`;
  const safeMsg = String(message || 'web update').replace(/[\r\n"]+/g, ' ').slice(0, 80);
  const commitMsg = `chore(data): ${safeMsg} [skip ci]`;
  const content = utf8ToBase64(JSON.stringify(records, null, 2) + '\n');

  const putRes = await fetch(url, {
    method: 'PUT',
    headers: {
      ...ghHeaders(env.GITHUB_TOKEN),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: commitMsg,
      content,
      sha,
      branch: 'main',
    }),
  });

  if (putRes.status === 409 || putRes.status === 422) {
    return jsonResp(
      { error: '屋企人啱啱更新咗紀錄，系統已自動重新載入最新數據，請再試一次。' },
      409
    );
  }

  if (!putRes.ok) {
    const errText = await putRes.text();
    return jsonResp({ error: `寫入 GitHub 失敗（HTTP ${putRes.status}）`, detail: errText }, putRes.status);
  }

  const updated = await putRes.json();
  return jsonResp({
    ok: true,
    sha: updated.content?.sha || sha,
    records,
  });
}
