/* Real Headed Playwright Draft-Only Adapter for Meta Business Suite (FB Page Reels + optional IG Reels bundle).
 * SAFETY INVARIANT: Clicks ONLY "Save as Draft" — NEVER clicks Publish / Share / Schedule live!
 * Immediately stops on Meta login / 2FA / checkpoint / CAPTCHA via ctx.assertSafeSession(). */
import fs from 'node:fs';

export const META_SUITE_REELS_URL = 'https://business.facebook.com/latest/reels_composer';

async function humanPause(page, minMs = 550, maxMs = 1150) {
  const ms = Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs));
  await page.waitForTimeout(ms);
}

async function attachVideoFile(page, mediaAbsPath) {
  if (!mediaAbsPath || !fs.existsSync(mediaAbsPath)) return false;
  const directInput = page.locator('input[type="file"][accept*="video"], input[type="file"]').first();
  if (await directInput.count() > 0) {
    await directInput.setInputFiles(mediaAbsPath, {timeout: 20000});
    return true;
  }
  const trigger = page.getByRole('button', {name: /add video|upload video|thêm video|tải video/i}).first();
  if (await trigger.isVisible().catch(() => false)) {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', {timeout: 15000}),
      trigger.click(),
    ]);
    await chooser.setFiles(mediaAbsPath);
    return true;
  }
  return false;
}

async function tryEnableInstagramCrosspost(page) {
  const candidates = [
    page.getByRole('checkbox', {name: /instagram/i}).first(),
    page.getByRole('switch', {name: /instagram/i}).first(),
  ];
  for (const loc of candidates) {
    if (await loc.isVisible().catch(() => false)) {
      const checked = await loc.isChecked().catch(() => false);
      if (!checked) {
        await loc.click().catch(() => {});
        await humanPause(page, 400, 800);
      }
      return true;
    }
  }
  return false;
}

async function tryFillCaption(page, caption) {
  const text = String(caption || '').trim();
  if (!text) return false;
  const candidates = [
    page.getByRole('textbox', {name: /describe your reel|caption|mô tả thước phim|mô tả|viết chú thích/i}).first(),
    page.locator('[contenteditable="true"][role="textbox"]').first(),
    page.locator('textarea').first(),
  ];
  for (const box of candidates) {
    if (await box.isVisible().catch(() => false)) {
      await box.click().catch(() => {});
      await humanPause(page, 300, 650);
      try {
        await box.fill(text);
      } catch {
        await page.keyboard.insertText(text);
      }
      return true;
    }
  }
  return false;
}

export async function runMetaSuiteDraftAdapter(page, ctx, {
  mediaAbsPath = '',
  copyText = '',
  isMetaBundle = false,
} = {}) {
  await ctx.assertSafeSession();
  await humanPause(page, 700, 1200);

  let igToggled = false;
  if (isMetaBundle) {
    igToggled = await tryEnableInstagramCrosspost(page);
    await ctx.assertSafeSession();
  }

  const fileAttached = await attachVideoFile(page, mediaAbsPath);
  if (fileAttached) {
    await humanPause(page, 1800, 2600);
    await ctx.assertSafeSession();
  }

  const captionFilled = await tryFillCaption(page, copyText);
  await humanPause(page, 600, 1100);
  await ctx.assertSafeSession();

  // STRICT DRAFT-ONLY GUARD: Look ONLY for Save as Draft / Save Draft — NEVER Publish / Share!
  const saveDraftBtn = page.getByRole('button', {
    name: /save as draft|save draft|lưu làm bản nháp|lưu bản nháp|lưu nháp/i,
  }).first();

  if (fileAttached && await saveDraftBtn.isVisible().catch(() => false)) {
    const enabled = await saveDraftBtn.isEnabled().catch(() => false);
    if (enabled) {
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
        igCrosspostToggled: igToggled,
        externalUrl: page.url() || META_SUITE_REELS_URL,
        handoffUrl: ctx.handoffUrl,
        profileId: ctx.profileId,
        mergedMetaBundle: isMetaBundle,
        message: isMetaBundle
          ? 'Đã lưu Bản nháp Meta Business Suite (FB Reels + IG Reels · Chỉ Nháp). Chủ kênh rà lại rồi bấm Đăng.'
          : 'Đã lưu Bản nháp Facebook Reels trên Meta Business Suite (Chỉ Nháp). Chủ kênh kiểm tra lại trước khi đăng.',
      };
    }
  }

  const screenshotPath = await ctx.captureScreenshot(`${ctx.channel}-meta-suite-review`);
  return {
    ok: true,
    status: 'needs_human',
    code: 'NEEDS_HUMAN_REVIEW',
    visibility: 'draft',
    humanPublishGate: true,
    fileAttached,
    captionFilled,
    igCrosspostToggled: igToggled,
    screenshotPath,
    externalUrl: page.url() || META_SUITE_REELS_URL,
    handoffUrl: ctx.handoffUrl,
    profileId: ctx.profileId,
    mergedMetaBundle: isMetaBundle,
    message: fileAttached
      ? 'Đã nạp video và caption vào Meta Business Suite nhưng nút Lưu nháp cần chủ kênh rà tay (tuyệt đối không tự bấm Đăng).'
      : 'Đã mở Meta Business Suite trên Chrome riêng sạch phiên. Chủ kênh thả file MP4 và bấm Lưu nháp.',
  };
}
