"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import PasswordField from "./PasswordField";
import {
  Activity,
  ArrowRight,
  ShieldCheck,
  Stethoscope,
  UserRound,
  UsersRound,
} from "lucide-react";
import { login, loginWithInviteToken } from "@/lib/api";
import { logoutSession } from "@/lib/auth-session";
import type { Me, Role } from "@/types/api";

type Experience = "clinic" | "apex" | "patient" | "platform";

const config: Record<
  Experience,
  {
    eyebrow: string;
    title: string;
    subtitle: string;
    badge: string;
    icon: typeof Activity;
    allowedRoles: Role[];
    successPath: string;
    placeholder: string;
    securityText: string;
  }
> = {
  clinic: {
    eyebrow: "Secure clinic access",
    title: "Welcome back.",
    subtitle:
      "A calm workspace for patients, care plans and today's clinical work.",
    badge: "Clinic workspace",
    icon: Stethoscope,
    allowedRoles: ["CLINIC_ADMIN", "CLINICIAN", "CLINIC_COORDINATOR"],
    successPath: "/dashboard",
    placeholder: "name@yourclinic.com",
    securityText:
      "Your clinic workspace is protected. Only authorized clinic team members can access patient information.",
  },
  apex: {
    eyebrow: "ApexCare operations",
    title: "Welcome to ApexCare.",
    subtitle:
      "Coordinate escalations, referrals and specialist care across clinics.",
    badge: "Apex workspace",
    icon: UsersRound,
    allowedRoles: [
      "APEXCARE_COORDINATOR",
      "APEXCARE_DIETITIAN",
      "APEXCARE_SPECIALIST",
    ],
    successPath: "/apex",
    placeholder: "team@apexcare.in",
    securityText:
      "ApexCare operations access is protected and restricted to authorized network team members.",
  },
  patient: {
    eyebrow: "Your care, simply presented",
    title: "Welcome back.",
    subtitle:
      "See what you need to do today and understand your care without medical jargon.",
    badge: "Patient app",
    icon: UserRound,
    allowedRoles: ["PATIENT"],
    successPath: "/patient",
    placeholder: "you@example.com",
    securityText: "Your account is protected by ApexCare authentication.",
  },
  platform: {
    eyebrow: "Platform administration",
    title: "Super Admin access.",
    subtitle:
      "Manage clinics, accounts, subscriptions and platform operations.",
    badge: "Super Admin workspace",
    icon: ShieldCheck,
    allowedRoles: ["PLATFORM_ADMIN"],
    successPath: "/platform",
    placeholder: "admin@apexcare.in",
    securityText:
      "Platform administration is restricted to authorized Super Admin accounts.",
  },
};

export default function LoginExperience({
  experience,
}: {
  experience: Experience;
}) {
  const router = useRouter();
  const copy = config[experience];
  const Icon = copy.icon;
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [inviteStatus, setInviteStatus] = useState("");
  const processedInviteRef = useRef(false);

  const completeLogin = useCallback(
    async (result: { accessToken: string; user: Me }) => {
      const matches = result.user.roles.some((role) =>
        copy.allowedRoles.includes(role),
      );
      if (!matches) {
        await logoutSession();
        throw Object.assign(
          new Error(`This account belongs to a different ApexCare workspace.`),
          { code: "WRONG_WORKSPACE" },
        );
      }
      localStorage.setItem("apexcare_user", JSON.stringify(result.user));
      if (result.user.mustChangePassword) {
        router.replace("/account/password");
        return;
      }
      const successPath = experience === "apex" && result.user.roles.includes("APEXCARE_COORDINATOR")
        ? "/apex/clinics"
        : copy.successPath;
      router.replace(successPath);
    },
    [copy.allowedRoles, copy.successPath, experience, router],
  );

  useEffect(() => {
    if (processedInviteRef.current || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const inviteToken = params.get("invite");
    if (!inviteToken) return;

    processedInviteRef.current = true;
    params.delete("invite");
    const nextSearch = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`,
    );

    setBusy(true);
    setErr("");
    setInviteStatus("Verifying your invitation link…");
    loginWithInviteToken(inviteToken)
      .then((result) => completeLogin(result))
      .catch((error) => {
        setInviteStatus("");
        setErr(
          error instanceof Error
            ? error.message
            : "This sign-in link is invalid or has expired. Sign in with your temporary password.",
        );
      })
      .finally(() => setBusy(false));
  }, [completeLogin]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setInviteStatus("");
    try {
      const result = await login(email.trim(), pw);
      await completeLogin(result);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main
      className={`login login-experience login-experience--${experience} page-enter`}
    >
      <section className="card glass login-card">
        <div className="brand login-brand">
          <div className="mark">
            <Activity size={20} />
          </div>
          <div>
            <b>ApexCare</b>
            <small>{copy.badge}</small>
          </div>
          <span className="login-workspace-label">
            {experience === "clinic"
              ? "CARE DELIVERY"
              : experience === "apex"
                ? "NETWORK OPERATIONS"
                : experience === "platform"
                  ? "PLATFORM ADMIN"
                  : "PATIENT PORTAL"}
          </span>
        </div>

        <div className="login-hero-icon glass-subtle">
          <Icon size={20} />
        </div>

        <div style={{ marginTop: 16 }}>
          <div className="eyebrow">{copy.eyebrow}</div>
          <h1 className="login-title">{copy.title}</h1>
          <p className="muted login-subtitle">{copy.subtitle}</p>
        </div>

        <form onSubmit={submit}>
          <div className="field">
            <label>Email</label>
            <input
              required
              autoComplete="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={copy.placeholder}
            />
          </div>

          <PasswordField
            id="login-password"
            label="Password"
            value={pw}
            onChange={setPw}
            autoComplete="current-password"
            placeholder="••••••••"
          />

          <Link href={`/account/forgot-password?next=/${experience}/login`}>
            Forgot password?
          </Link>

          {inviteStatus && (
            <div className="alert page-enter" role="status" aria-live="polite">
              {inviteStatus}
            </div>
          )}

          {err && (
            <div className="alert alert-error page-enter" role="alert">
              {err}
            </div>
          )}

          <button
            className="primary login-submit"
            disabled={busy}
            aria-busy={busy}
          >
            <span>{busy ? "Signing in…" : "Continue"}</span>
            <ArrowRight size={15} className={busy ? "button-spinner" : ""} />
          </button>
        </form>

        <div className="login-security muted">
          <ShieldCheck size={15} />
          <span>{copy.securityText}</span>
        </div>
      </section>
    </main>
  );
}
