// Always-On Headless Browser Sync Worker for StreamBridge Studio
// Run with: npm install playwright && npx playwright install chromium && node dramalive-headless-worker.mjs

import { chromium } from 'playwright';

const CONFIG = {
  targetUrl: "https://web.dramalive.cc/",
  fgCode: "232425",
  fgInputSelector: "input[type=\"text\"], input[name*=\"fg\" i], input[placeholder*=\"FG\" i], input",
  submitSelector: "button[type=\"submit\"], button",
  apiInterceptPattern: new RegExp("playlist|channels|series|m3u|fg|get", 'i'),
  refreshIntervalMs: 900000,
  keepAlive: true,
  headless: true,
  webhookUrl: "https://ais-dev-ouwfdh2v6sqxpegya6ulce-751601959648.europe-west2.run.app/api/sync/webhook",
  webhookToken: "b676590bf5905bc5b19d8e9e655ffeaeae0f5fbd69322a89",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

function normalizeItems(rawPayload) {
  const list = Array.isArray(rawPayload)
    ? rawPayload
    : rawPayload?.channels || rawPayload?.items || rawPayload?.data || rawPayload?.list || [];
  if (!Array.isArray(list)) return [];

  return list
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const title = String(entry.name || entry.title || entry.channel_name || '').trim();
      const streamUrl = String(entry.url || entry.stream_url || entry.stream || entry.link || '').trim();
      if (!title || !/^https?:\/\//i.test(streamUrl)) return null;
      const category = String(entry.category || entry.group || entry.category_name || 'عام').trim();
      const isSeries = /series|vod|مسلسل|حلق/i.test(`${entry.type || ''} ${category} ${title}`);
      return {
        kind: isSeries ? 'series' : 'channel',
        title,
        category,
        streamUrl,
        posterUrl: String(entry.logo || entry.poster || entry.stream_icon || '').trim(),
        quality: String(entry.quality || '').trim(),
        language: String(entry.language || 'العربية').trim(),
      };
    })
    .filter(Boolean);
}

async function pushToBridge(items, workerNote) {
  if (!items.length) {
    console.log('[Worker] No stream items discovered in this cycle.');
    return;
  }
  const response = await fetch(CONFIG.webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${CONFIG.webhookToken}`,
    },
    body: JSON.stringify({
      mode: 'replace',
      items,
      workerNote,
    }),
  });
  if (!response.ok) {
    throw new Error(`Webhook HTTP ${response.status}: ${await response.text()}`);
  }
  console.log(`[Worker] Synced ${items.length} items to StreamBridge Studio.`);
}

async function runSyncCycle(page) {
  const capturedItems = [];

  const responseHandler = async (res) => {
    try {
      const url = res.url();
      const ct = res.headers()['content-type'] || '';
      if (CONFIG.apiInterceptPattern.test(url) || ct.includes('json')) {
        if (ct.includes('json')) {
          const data = await res.json().catch(() => null);
          if (data) {
            capturedItems.push(...normalizeItems(data));
          }
        }
      }
    } catch {
      // Ignore non-JSON or closed responses
    }
  };

  page.on('response', responseHandler);

  try {
    console.log(`[Worker] Opening ${CONFIG.targetUrl} ...`);
    await page.goto(CONFIG.targetUrl, { waitUntil: 'networkidle', timeout: 45000 });

    const inputLocator = page.locator(CONFIG.fgInputSelector).first();
    if (await inputLocator.isVisible({ timeout: 8000 }).catch(() => false)) {
      await inputLocator.fill(CONFIG.fgCode);
      const submitLocator = page.locator(CONFIG.submitSelector).first();
      if (await submitLocator.isVisible({ timeout: 3000 }).catch(() => false)) {
        await submitLocator.click();
      } else {
        await inputLocator.press('Enter');
      }
      console.log(`[Worker] Submitted FG code ${CONFIG.fgCode}. Waiting for channels & series...`);
      await page.waitForTimeout(6000);
    }

    // Fallback DOM extraction if streams/links are rendered directly in DOM
    const domItems = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('[data-stream], a[href*=".m3u8"], .channel-card, .series-card'));
      return nodes
        .map((el) => {
          const title = el.getAttribute('data-title') || el.textContent?.trim() || '';
          const streamUrl = el.getAttribute('data-stream') || el.getAttribute('href') || '';
          const poster = el.querySelector('img')?.getAttribute('src') || '';
          return { title, streamUrl, posterUrl: poster };
        })
        .filter((x) => x.title && /^https?:\/\//i.test(x.streamUrl));
    });

    const combined = [...capturedItems, ...normalizeItems(domItems)];
    const uniqueByUrl = Array.from(new Map(combined.map((item) => [item.streamUrl, item])).values());
    await pushToBridge(uniqueByUrl, `Auto-sync via FG ${CONFIG.fgCode}`);
  } finally {
    page.off('response', responseHandler);
  }
}

async function main() {
  const browser = await chromium.launch({
    headless: CONFIG.headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const context = await browser.newContext({ userAgent: CONFIG.userAgent });
  const page = await context.newPage();

  let backoffMs = 5000;
  do {
    try {
      await runSyncCycle(page);
      backoffMs = 5000;
    } catch (err) {
      console.error('[Worker] Cycle failed:', err);
      await new Promise((r) => setTimeout(r, backoffMs));
      backoffMs = Math.min(backoffMs * 2, 120000);
    }
    if (CONFIG.keepAlive) {
      await new Promise((r) => setTimeout(r, CONFIG.refreshIntervalMs));
    }
  } while (CONFIG.keepAlive);

  await browser.close();
}

main().catch((err) => {
  console.error('[Worker] Fatal error:', err);
  process.exit(1);
});
