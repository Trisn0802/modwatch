import express from "express";
import { config } from "../../config.js";
import { getSettings, setSetting } from "../../settings.js";
import { scheduleNext, schedulerState } from "../../scheduler.js";
import { clearSourceCache } from "../../sources/http.js";
import { telegramSend } from "../../notify.js";
import { requireAdmin, flash } from "../../middleware.js";
import { logActivity } from "../../activity.js";
import { CHANNEL } from "../../labels.js";

export const settingsRouter = express.Router();

async function settingsLocals() {
  const settings = await getSettings();
  return {
    settings,
    scheduler: schedulerState(),
    env: {
      curseforgeReady: config.curseforgeReady,
      curseforgeFallback: config.curseforgeFallback,
      githubReady: Boolean(config.githubToken),
      telegramReady: config.telegramReady,
      webhookReady: Boolean(settings.webhook_url || config.webhookUrl),
      webhookUrl: settings.webhook_url || config.webhookUrl || "",
      appUrl: config.appUrl,
      contact: config.contact,
    },
  };
}

settingsRouter.get("/settings", requireAdmin, async (req, res, next) => {
  try {
    res.render("admin/settings-general.njk", {
      page: "settings",
      title: "Settings",
      section: "general",
      channelLabels: CHANNEL,
      ...(await settingsLocals()),
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.post("/settings/general", requireAdmin, async (req, res, next) => {
  try {
    const hours = Math.max(1, Math.min(168, Number.parseInt(req.body.check_interval_hours, 10) || 6));
    const channel = ["release", "beta", "alpha"].includes(req.body.default_channel_policy)
      ? req.body.default_channel_policy
      : "release";
    await setSetting("check_interval_hours", hours);
    await setSetting("default_channel_policy", channel);
    await scheduleNext();
    await logActivity({
      userId: req.session.user.id, action: "settings_updated", subjectType: "settings",
      meta: { check_interval_hours: hours, default_channel_policy: channel },
    });
    flash(req, "ok", `Check interval set to ${hours} hours.`);
    res.redirect("/settings");
  } catch (err) {
    next(err);
  }
});

settingsRouter.get("/settings/notifications", requireAdmin, async (req, res, next) => {
  try {
    res.render("admin/settings-notifications.njk", {
      page: "settings",
      title: "Notifications",
      section: "notifications",
      ...(await settingsLocals()),
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.post("/settings/notifications", requireAdmin, async (req, res, next) => {
  try {
    const webhookUrl = String(req.body.webhook_url || "").trim();
    if (webhookUrl && !/^https?:\/\//i.test(webhookUrl)) {
      flash(req, "error", "The MyWebhook endpoint must start with http:// or https://.");
      return res.redirect("/settings/notifications");
    }
    await setSetting("webhook_enabled", req.body.webhook_enabled === "on");
    await setSetting("webhook_url", webhookUrl);
    flash(req, "ok", "Notification delivery saved.");
    res.redirect("/settings/notifications");
  } catch (err) {
    next(err);
  }
});

settingsRouter.post("/settings/notifications/test", requireAdmin, async (req, res, next) => {
  try {
    const sent = await telegramSend("ModWatch · test notification\nMyWebhook is connected to your instance.");
    flash(req, sent ? "ok" : "error", sent
      ? "Test message sent through MyWebhook."
      : "MyWebhook is not ready. Save an endpoint and enable delivery first.");
    res.redirect("/settings/notifications");
  } catch (err) {
    next(err);
  }
});

settingsRouter.get("/settings/sources", requireAdmin, async (req, res, next) => {
  try {
    res.render("admin/settings-sources.njk", {
      page: "settings",
      title: "Sources",
      section: "sources",
      ...(await settingsLocals()),
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.post("/settings/sources", requireAdmin, async (req, res, next) => {
  try {
    await setSetting("curseforge_enabled", req.body.curseforge_enabled === "on");
    clearSourceCache();
    await logActivity({
      userId: req.session.user.id, action: "settings_updated", subjectType: "settings",
      meta: { curseforge_enabled: req.body.curseforge_enabled === "on" },
    });
    flash(req, "ok", "Source settings saved. The cache was cleared.");
    res.redirect("/settings/sources");
  } catch (err) {
    next(err);
  }
});

settingsRouter.post("/settings/sources/clear-cache", requireAdmin, async (req, res) => {
  clearSourceCache();
  flash(req, "ok", "Source cache cleared. The next check fetches fresh data.");
  res.redirect("/settings/sources");
});
