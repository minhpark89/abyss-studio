/* Real Headed Playwright Draft-Only Adapter for Facebook Personal Profile Reels (facebook.com/reels/create).
 * Official Meta Graph API does NOT support Personal Profiles — this runs strictly on an isolated
 * dedicated Chrome profile (NEVER personal PC Chrome Profile 30/33) and STOPS cleanly before Post! */
import fs from 'node:fs';

export const FB_PROFILE_REELS_URL = 'https://www.facebook.com/reels/create';

async function humanPause(page, minMs = 600, maxMs = 1200) {
  const ms = Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs));
  await page.waitForTimeout(ms);
}

async function attachVideo(page, mediaAbsPath) {
  if (!mediaAbsPath || !fs.existsSync(mediaAbsPath)) return false;
  const direct = page.locator('input[type="file"][accept*="video"], input[type="file"]').first();
  if (await direct.count() > 0) {
    await direct.setInputFiles(mediaAbsPath, {timeout: 20000});
    return true;
  }
  const addBtn = page.getByRole('button', {name: /add video|thêm video|upload/i}).first();
  if (await addBtn.isVisible().catch(() => false)) {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', {timeout: 15000}),
      addBtn.click(),
    ]);
    await chooser.setFiles(mediaAbsPath);
    return true;
  }
  return false;
}

async function advanceToCaptionStep(page, ctx) {
  // Click ONLY "Next" / "Tiếp" (up to 2 steps) to reach caption composer — NEVER click Post/Publish/Share!
  for (let step = 0; step < 2; step += 1) {
    const captionVisible = await page.getByRole('textbox', {name: /describe your reel|mô tả thước phim|mô tả|caption/i})
      .first().isVisible().catch(() => false);
    if (captionVisible) return true;

    const nextBtn = page.getByRole('button', {name: /^(?:next|tiếp|tiếp tục)$/i}).first();
    if (await nextBtn.isVisible().catch(() => false) && await nextBtn.isEnabled().catch(() => false)) {
      await nextBtn.click();
      await humanPause(page, 900, 1500);
      await ctx.assertSafeSession();
    } else {
      break;
    }
  }
  return false;
}

async function fillReelCaption(page, caption) {
  const text = String(caption || '').trim();
  if (!text) return false;
  const candidates = [
    page.getByRole('textbox', {name: /describe your reel|mô tả thước phim|caption|mô tả/i}).first(),
    page.locator('[contenteditable="true"][role="textbox"]').first(),
    page.locator('textarea').first(),
  ];
  for (const box of candidates) {
    if (await box.isVisible().catch(() => false)) {
      await box.click().catch(() => {});
      await humanPause(page, 300, 600);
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

export async function runFbProfileReelsDraftAdapter(page, ctx, {
  mediaAbsPath = '',
  copyText = '',
} = {}) {
  await ctx.assertSafeSession();
  await humanPause(page, 700, 1300);

  const fileAttached = await attachVideo(page, mediaAbsPath);
  if (fileAttached) {
    await humanPause(page, 1800, 2600);
    await ctx.assertSafeSession();
    await advanceToCaptionStep(page, ctx);
  }

  const captionFilled = await fillReelCaption(page, copyText);
  await humanPause(page, 500, 900);
  await ctx.assertSafeSession();

  // If Facebook Personal Reels exposes a Save Draft button, use it; otherwise STOP cleanly before Post!
  const draftBtn = page.getByRole('button', {name: /save as draft|save draft|lưu bản nháp|lưu nháp/i}).first();
  if (fileAttached && await draftBtn.isVisible().catch(() => false) && await draftBtn.isEnabled().catch(() => false)) {
    await draftBtn.click();
    await humanPause(page, 1200, 1800);
    await ctx.assertSafeSession();
    return {
      ok: true,
      status: 'draft_ready',
      visibility: 'draft',
      humanPublishGate: true,
      fileAttached,
      captionFilled,
      externalUrl: page.url() || FB_PROFILE_REELS_URL,
      handoffUrl: ctx.handoffUrl,
      profileId: ctx.profileId,
      message: 'Đã lưu Bản nháp Facebook Reels Cá nhân trên Chrome riêng. Chủ kênh rà lại rồi tự bấm Đăng.',
    };
  }

  const screenshotPath = await ctx.captureScreenshot(`${ctx.channel}-fb-profile-review`);
  return {
    ok: true,
    status: 'needs_human',
    code: 'NEEDS_HUMAN_REVIEW',
    visibility: 'draft',
    humanPublishGate: true,
    fileAttached,
    captionFilled,
    screenshotPath,
    externalUrl: page.url() || FB_PROFILE_REELS_URL,
    handoffUrl: ctx.handoffUrl,
    profileId: ctx.profileId,
    message: fileAttached
      ? 'Đã nạp video và điền caption trên Facebook Cá nhân — AI Chrome dừng an toàn ngay trước nút Đăng (NEEDS_HUMAN_REVIEW) để chủ kênh tự duyệt.'
      : 'Đã mở Facebook Reels Cá nhân trên Chrome riêng. Chủ kênh chọn MP4 và tự duyệt trước khi đăng.',
  };
}
