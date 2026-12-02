import express from "express";
import bcrypt from "bcryptjs";
import { query } from "../../db.js";
import { createRoleRequest } from "../../role-requests.js";
import { broadcastRefresh } from "../../realtime.js";
import { flash, csrfValid } from "../../middleware.js";
import { createNotifications } from "../../notify.js";
import { logActivity } from "../../activity.js";
import { avatarUpload, receiveUpload, uploadPath, removeUpload, uploadMessage, finalizeImage } from "../../uploads.js";

export const settingsAccountRouter = express.Router();

settingsAccountRouter.get("/settings/account", async (req, res, next) => {
  try {
    const { rows } = await query("SELECT * FROM users WHERE id = $1", [req.session.user.id]);
    res.render("app/settings-account.njk", {
      page: "settings",
      title: "Account",
      section: "account",
      account: rows[0],
    });
  } catch (err) {
    next(err);
  }
});

settingsAccountRouter.post("/settings/account", async (req, res, next) => {
  try {
    await receiveUpload(avatarUpload, req, res);
    if (!csrfValid(req)) {
      await removeUpload(uploadPath(req.file, "avatars"));
      return res.status(403).render("app/403.njk", {
        page: "", title: "Request expired",
        message: "Your form session expired. Reload the page and try again.",
      });
    }
    const { rows } = await query("SELECT * FROM users WHERE id = $1", [req.session.user.id]);
    const current = rows[0];
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    if (!name || !email.includes("@")) {
      await removeUpload(uploadPath(req.file, "avatars"));
      flash(req, "error", "A name and a valid email are required.");
      return res.redirect("/settings/account");
    }
    const duplicate = await query("SELECT 1 FROM users WHERE email = $1 AND id <> $2", [email, req.session.user.id]);
    if (duplicate.rows.length) {
      await removeUpload(uploadPath(req.file, "avatars"));
      flash(req, "error", "That email is already used by another account.");
      return res.redirect("/settings/account");
    }
    let avatarPath = current.avatar_path;
    if (req.file) {
      try {
        avatarPath = await finalizeImage(req.file, "avatars");
      } catch (err) {
        flash(req, "error", uploadMessage(err));
        return res.redirect("/settings/account");
      }
      await removeUpload(current.avatar_path);
    } else if (req.body.remove_avatar === "1") {
      await removeUpload(current.avatar_path);
      avatarPath = null;
    }
    await query("UPDATE users SET name = $1, email = $2, avatar_path = $3 WHERE id = $4", [
      name, email, avatarPath, req.session.user.id,
    ]);
    req.session.user.name = name;
    req.session.user.email = email;
    req.session.user.avatar_path = avatarPath;
    await logActivity({ userId: req.session.user.id, action: "user_updated", subjectType: "user", subjectId: req.session.user.id, meta: { self: true } });
    flash(req, "ok", "Account details saved.");
    res.redirect("/settings/account");
  } catch (err) {
    if (err?.code === "LIMIT_FILE_SIZE" || err?.code === "IMAGE_TYPE") {
      flash(req, "error", uploadMessage(err));
      return res.redirect("/settings/account");
    }
    next(err);
  }
});

settingsAccountRouter.post("/settings/account/request-admin", async (req, res, next) => {
  try {
    const { rows } = await query("SELECT id, name, email, role FROM users WHERE id = $1", [req.session.user.id]);
    const user = rows[0];
    if (!user) return next();
    if (user.role === "admin") {
      flash(req, "ok", "This account is already an admin.");
      return res.redirect("/settings/account");
    }
    const note = String(req.body.note || "").trim().slice(0, 500);
    const { rows: admins } = await query("SELECT id FROM users WHERE role = 'admin' AND status = 'active'");
    if (!admins.length) {
      flash(req, "error", "There is no active admin to receive the request.");
      return res.redirect("/settings/account");
    }
    const request = await createRoleRequest(user.id, note);
    if (!request) {
      flash(req, "ok", "Your admin request is already waiting for a decision.");
      return res.redirect("/settings/account");
    }
    await createNotifications({
      kind: "request",
      title: `Admin role requested by ${user.name}`,
      body: `${user.email}${note ? ` · ${note}` : " · No note attached."} Review it on the Approvals page.`,
      userIds: admins.map((admin) => admin.id),
    });
    await logActivity({
      userId: user.id,
      action: "role_requested",
      subjectType: "role_request",
      subjectId: request.id,
      meta: { role: "admin", note },
    });
    // The write happened on /settings, so the generic middleware broadcasts a
    // "settings" refresh. Approvals needs its own scope to update live.
    await broadcastRefresh("approvals", { reason: "role_request", requestId: request.id }).catch(() => {});
    flash(req, "ok", "Admin request sent. An admin will review it on Approvals.");
    res.redirect("/settings/account");
  } catch (err) {
    next(err);
  }
});

settingsAccountRouter.post("/settings/account/password", async (req, res, next) => {
  try {
    const current = String(req.body.current_password || "");
    const nextPassword = String(req.body.new_password || "");
    const confirm = String(req.body.confirm_password || "");
    if (nextPassword.length < 8) {
      flash(req, "error", "The new password must be at least 8 characters.");
      return res.redirect("/settings/account");
    }
    if (nextPassword !== confirm) {
      flash(req, "error", "The new passwords do not match.");
      return res.redirect("/settings/account");
    }
    const { rows } = await query("SELECT password_hash FROM users WHERE id = $1", [req.session.user.id]);
    if (!(await bcrypt.compare(current, rows[0].password_hash))) {
      flash(req, "error", "Your current password is not correct.");
      return res.redirect("/settings/account");
    }
    await query("UPDATE users SET password_hash = $1 WHERE id = $2", [
      await bcrypt.hash(nextPassword, 12),
      req.session.user.id,
    ]);
    flash(req, "ok", "Password updated.");
    res.redirect("/settings/account");
  } catch (err) {
    next(err);
  }
});

settingsAccountRouter.use((err, req, res, next) => {
  if (err?.code === "LIMIT_FILE_SIZE" || err?.code === "IMAGE_TYPE") {
    flash(req, "error", uploadMessage(err));
    return res.redirect("/settings/account");
  }
  next(err);
});
