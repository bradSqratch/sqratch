"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { signOut } from "next-auth/react";
import { toast } from "sonner";
import {
  deleteUploadedAsset,
  isDefiniteSaveRejection,
  fetchJson,
  getErrorMessage,
} from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { validatePassword } from "@/lib/password-policy";
import { cn } from "@/lib/utils";

type UserProfile = {
  id: string;
  name: string | null;
  email: string;
  imageUrl: string | null;
};

/** Password field with a right-aligned visibility toggle button. */
function PasswordInput({
  visible,
  onToggleVisibility,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "type"> & {
  visible: boolean;
  onToggleVisibility: () => void;
}) {
  return (
    <div className="relative">
      <Input
        type={visible ? "text" : "password"}
        className={cn("border-edge/10 bg-inset/20 pr-10 text-ink", className)}
        {...props}
      />
      <button
        type="button"
        onClick={onToggleVisibility}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        disabled={props.disabled}
        className="absolute inset-y-0 right-0 flex items-center rounded-r-md px-3 text-copy-60 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer"
      >
        {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

export default function ProfilePage() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [name, setName] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordSubmitAttempted, setPasswordSubmitAttempted] = useState(false);
  const [passwordServerError, setPasswordServerError] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const currentPasswordError =
    passwordSubmitAttempted && !currentPassword
      ? "Current password is required."
      : null;
  const newPasswordError = newPassword
    ? (validatePassword(newPassword) ??
        (currentPassword && newPassword === currentPassword
          ? "New password must be different from the current password."
          : null))
    : passwordSubmitAttempted
      ? "New password is required."
      : null;
  const confirmPasswordError =
    confirmPassword && newPassword !== confirmPassword
      ? "New password and confirmation do not match."
      : passwordSubmitAttempted && !confirmPassword
        ? "Please confirm your new password."
        : null;

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError(null);

    try {
      const data = await fetchJson<UserProfile>("/api/user/profile");
      setProfile(data);
      setName(data.name || "");
      setImageUrl(data.imageUrl || "");
    } catch (loadFailure) {
      setLoadError(getErrorMessage(loadFailure, "Failed to load profile."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    return () => {
      if (avatarPreview) {
        URL.revokeObjectURL(avatarPreview);
      }
    };
  }, [avatarPreview]);

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    if (avatarPreview) {
      URL.revokeObjectURL(avatarPreview);
    }

    setPendingAvatarFile(file);
    setAvatarPreview(URL.createObjectURL(file));
    setError(null);
    event.target.value = "";
  }

  function handleCancelAvatar() {
    setPendingAvatarFile(null);
    if (avatarPreview) {
      URL.revokeObjectURL(avatarPreview);
      setAvatarPreview(null);
    }
  }

  function handlePasswordDialogOpenChange(open: boolean) {
    if (!open && passwordSaving) {
      return;
    }
    setPasswordDialogOpen(open);
    if (!open) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSubmitAttempted(false);
      setPasswordServerError(null);
      setShowCurrentPassword(false);
      setShowNewPassword(false);
      setShowConfirmPassword(false);
    }
  }

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile) {
      return;
    }
    setSaving(true);
    setError(null);

    let nextImageUrl = imageUrl;
    let uploadedImageUrl: string | null = null;

    try {
      if (pendingAvatarFile) {
        const formData = new FormData();
        formData.append("file", pendingAvatarFile);

        const uploadResult = await fetchJson<{ fileUrl: string }>(
          "/api/uploads/user-avatar",
          {
            method: "POST",
            body: formData,
          },
        );

        nextImageUrl = uploadResult.fileUrl;
        uploadedImageUrl = uploadResult.fileUrl;
      }

      const updated = await fetchJson<UserProfile>("/api/user/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          imageUrl: nextImageUrl,
        }),
      });
      setProfile(updated);
      setName(updated.name || "");
      setImageUrl(updated.imageUrl || "");
      setPendingAvatarFile(null);
      if (avatarPreview) {
        URL.revokeObjectURL(avatarPreview);
        setAvatarPreview(null);
      }
      toast.success("Profile updated.");
    } catch (saveError) {
      if (uploadedImageUrl && isDefiniteSaveRejection(saveError)) {
        await deleteUploadedAsset(uploadedImageUrl);
      }
      if (uploadedImageUrl && !isDefiniteSaveRejection(saveError)) {
        setImageUrl(uploadedImageUrl);
        setPendingAvatarFile(null);
      }
      setError(getErrorMessage(saveError, "Failed to update profile."));
    } finally {
      setSaving(false);
    }
  }

  async function handleChangePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordSubmitAttempted(true);
    setPasswordServerError(null);

    if (
      !currentPassword ||
      !newPassword ||
      Boolean(validatePassword(newPassword)) ||
      newPassword === currentPassword ||
      !confirmPassword ||
      newPassword !== confirmPassword
    ) {
      return;
    }

    setPasswordSaving(true);

    try {
      await fetchJson("/api/user/change-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
        }),
      });

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSubmitAttempted(false);
      await signOut({ callbackUrl: "/login" });
    } catch (saveError) {
      setPasswordServerError(
        getErrorMessage(saveError, "Failed to change password."),
      );
    } finally {
      setPasswordSaving(false);
    }
  }

  return (
    <div className="min-h-screen p-8 text-ink">
      <h1 className="text-3xl font-semibold">Profile and security</h1>
      <p className="mt-2 text-sm text-copy-65">
        Manage your display name, profile image, and account password.
      </p>

      <PageCard className="mt-6">
        {loading ? (
          <p className="text-sm text-copy-65">Loading profile...</p>
        ) : !profile ? (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 break-words text-sm text-red-700 dark:text-red-300">
              {loadError ?? "Failed to load profile."}
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadProfile()}
              className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
            >
              Retry
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
              <div className="h-24 w-24 overflow-hidden rounded-full border border-edge/10 bg-glass-5">
                {avatarPreview || imageUrl ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={avatarPreview || imageUrl}
                      alt={profile.name || "Profile"}
                      className="h-full w-full object-cover"
                    />
                  </>
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-copy-40">
                    No image
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp"
                  onChange={handleUpload}
                  disabled={saving}
                  className="hidden"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={saving}
                    className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                  >
                    {pendingAvatarFile ? "Image selected" : "Upload profile image"}
                  </Button>
                  {pendingAvatarFile ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={handleCancelAvatar}
                      disabled={saving}
                      className="rounded-full text-copy-65 hover:bg-glass-10 hover:text-ink"
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
                <p className="text-xs text-copy-45">
                  PNG, JPG, JPEG, WEBP up to 5 MB.
                </p>
                {pendingAvatarFile ? (
                  <p className="text-xs text-copy-45">
                    Pending file: {pendingAvatarFile.name}. Save profile to upload and apply it.
                  </p>
                ) : null}
              </div>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="profile-name" className="text-copy-70">
                  Name
                </Label>
                <Input
                  id="profile-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="border-edge/10 bg-inset/20 text-ink"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="profile-email" className="text-copy-70">
                  Email
                </Label>
                <Input
                  id="profile-email"
                  value={profile.email}
                  disabled
                  className="border-edge/10 bg-inset/20 text-copy-60"
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {error}
              </p>
            )}

            <Button
              type="submit"
              disabled={saving || !profile}
              className="rounded-full border border-edge bg-primary text-primary-foreground"
            >
              {saving ? "Saving..." : "Save profile"}
            </Button>
          </form>
        )}
      </PageCard>

      <PageCard className="mt-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-4">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-edge/10 bg-glass-5 text-ink">
              <KeyRound className="size-4" />
            </div>
            <div>
              <h2 className="text-xl font-semibold">Password</h2>
              <p className="mt-1 text-sm text-copy-60">
                Update your account password to keep your account secure.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => setPasswordDialogOpen(true)}
            className="shrink-0 rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            Change password
          </Button>
        </div>
      </PageCard>

      <Dialog open={passwordDialogOpen} onOpenChange={handlePasswordDialogOpenChange}>
        <DialogContent className="border-edge/10 bg-card dark:bg-[#0B183D] text-ink sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
            <DialogDescription className="text-copy-60">
              Use a strong password with at least 8 characters, including a letter and a number. You will be signed out after updating.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleChangePassword} noValidate className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="current-password" className="text-copy-70">
                Current password
              </Label>
              <PasswordInput
                id="current-password"
                autoComplete="current-password"
                value={currentPassword}
                aria-invalid={Boolean(currentPasswordError)}
                onChange={(event) => {
                  setCurrentPassword(event.target.value);
                  setPasswordServerError(null);
                }}
                visible={showCurrentPassword}
                onToggleVisibility={() => setShowCurrentPassword((prev) => !prev)}
                disabled={passwordSaving}
              />
              {currentPasswordError && (
                <p role="alert" className="text-xs text-red-700 dark:text-red-300">
                  {currentPasswordError}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="new-password" className="text-copy-70">
                New password
              </Label>
              <PasswordInput
                id="new-password"
                autoComplete="new-password"
                value={newPassword}
                aria-invalid={Boolean(newPasswordError)}
                onChange={(event) => {
                  setNewPassword(event.target.value);
                  setPasswordServerError(null);
                }}
                visible={showNewPassword}
                onToggleVisibility={() => setShowNewPassword((prev) => !prev)}
                disabled={passwordSaving}
              />
              {newPasswordError && (
                <p role="alert" className="text-xs text-red-700 dark:text-red-300">
                  {newPasswordError}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="confirm-password" className="text-copy-70">
                Confirm new password
              </Label>
              <PasswordInput
                id="confirm-password"
                autoComplete="new-password"
                value={confirmPassword}
                aria-invalid={Boolean(confirmPasswordError)}
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  setPasswordServerError(null);
                }}
                visible={showConfirmPassword}
                onToggleVisibility={() => setShowConfirmPassword((prev) => !prev)}
                disabled={passwordSaving}
              />
              {confirmPasswordError && (
                <p role="alert" className="text-xs text-red-700 dark:text-red-300">
                  {confirmPasswordError}
                </p>
              )}
            </div>

            {passwordServerError && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">
                {passwordServerError}
              </p>
            )}

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={passwordSaving}
                onClick={() => handlePasswordDialogOpenChange(false)}
                className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={passwordSaving}
                className="rounded-full border border-edge bg-primary text-primary-foreground"
              >
                {passwordSaving ? "Updating..." : "Update password"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
