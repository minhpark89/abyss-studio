/* Real Headed Playwright Draft-Only Adapter for TikTok Studio (tiktok.com/tiktokstudio/upload).
 * SAFETY INVARIANTS:
 * - Clicks ONLY "Save draft" — NEVER clicks "Post" / "Đăng"!
 * - Immediately stops on TikTok login / 2FA / puzzle-CAPTCHA (`AUTH_OR_CAPTCHA_STOP`, ZERO CAPTCHA bypass!). */
import fs from 'node:fs';

export const TIKTOK_STUDIO_UPLOAD_URL = 'https://www.tiktok.com/tiktokstudio/upload';

async function humanPause(page, minMs = 600, maxMs = 1300) {
  const ms = Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs));
  await page.waitForTimeout(ms);
}

async function attachVideo(page, mediaAbsPath) {
  if (!mediaAbsPath || !fs.existsSync(mediaAbsPath)) return false;
  const fileInput = page.locator('input[type="file"][accept*="video"], input[type="file"]').first();
  if (await fileInput.count() > 0) {
    await fileInput.setInputFiles(mediaAbsPath, {timeout: 20000});
    return true;
  }
  const selectBtn = page.getByRole('button', {name: /select video|select file|chọn video|chọn tệp/i}).first();
  if (await selectBtn.isVisible().catch(() => false)) {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', {timeout: 15000}),
      selectBtn.click(),
    ]);
    await chooser.setFiles(mediaAbsPath);
    return true;
  }
  return false;
}

async function fillTikTokCaption(page, caption) {
  const text = String(caption || '').trim();
  if (!text) return false;
  const candidates = [
    page.locator('.public-DraftEditor-content[contenteditable="true"]').first(),
    page.getByRole('textbox', {name: /caption|share more about your video|mô tả|chú thích/i}).first(),
    page.locator('[contenteditable="true"]').first(),
  ];
  for (const box of candidates) {
    if (await box.isVisible().catch(() => false)) {
      await box.click().catch(() => {});
      await humanPause(page, 300, 600);
      await page.keyboard.press('Control+A').catch(() => {});
      await page.keyboard.press('Backspace').catch(() => {});
      await humanPause(page, 200, 400);
      await page.keyboard.insertText(text);
      return true;
    }
  }
  return false;
}

async function waitForUploadReady(page, ctx, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await ctx.assertSafeSession();
    const saveDraft = page.getByRole('button', {name: /save draft|lưu bản nháp|lưu nháp/i}).first();
    if (await saveDraft.isVisible().catch(() => false) && await saveDraft.isEnabled().catch(() => false)) {
      return saveDraft;
    }
    await page.waitForTimeout(1500);
  }
  return null;
}

export async function runTikTokStudioDraftAdapter(page, ctx, {
  mediaAbsPath = '',
  copyText = '',
} = {}) {
  await ctx.assertSafeSession();
  await humanPause(page, 800, 1400);

  const fileAttached = await attachVideo(page, mediaAbsPath);
  if (fileAttached) {
    await humanPause(page, 1800, 2600);
    await ctx.assertSafeSession();
  }

  const captionFilled = await fillTikTokCaption(page, copyText);
  await humanPause(page, 600, 1100);
  await ctx.assertSafeSession();

  // Wait for upload readiness and click ONLY "Save draft" — NEVER click "Post" / "Đăng"!
  const saveDraftBtn = fileAttached ? await waitForUploadReady(page, ctx, 45000) : null;
  if (saveDraftBtn) {
    await saveDraftBtn.click();
    await humanPause(page, 1400, 2200);
    await ctx.assertSafeSession();
    return {
      ok: true,
      status: 'draft_ready',
      visibility: 'draft',
      humanPublishGate: true,
      fileAttached,
      captionFilled,
      externalUrl: page.url() || TIKTOK_STUDIO_UPLOAD_URL,
      handoffUrl: ctx.handoffUrl,
      profileId: ctx.profileId,
      message: 'Đã lưu Bản nháp (Save draft) trên TikTok Studio bằng Chrome riêng. Chủ kênh rà lại rồi tự bấm Đăng.',
    };
  }

  const screenshotPath = await ctx.captureScreenshot(`${ctx.channel}-tiktok-studio-review`);
  return {
    ok: true,
    status: 'needs_human',
    code: 'NEEDS_HUMAN_REVIEW',
    visibility: 'draft',
    humanPublishGate: true,
    fileAttached,
    captionFilled,
    screenshotPath,
    externalUrl: page.url() || TIKTOK_STUDIO_UPLOAD_URL,
    handoffUrl: ctx.handoffUrl,
    profileId: ctx.profileId,
    message: fileAttached
      ? 'Đã nạp video và caption vào TikTok Studio — nút Save draft chưa sẵn sàng nên AI Chrome dừng an toàn để chủ kênh kiểm tra.'
      : 'Đã mở TikTok Studio trên Chrome riêng sạch phiên. Chủ kênh chọn tệp MP4 và lưu bản nháp.',
  };
}
