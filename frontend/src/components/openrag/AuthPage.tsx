"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";
import { KeyRound, Mail, AlertTriangle, Eye, EyeOff, Sparkles, ExternalLink } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { useLanguage } from "@/context/LanguageContext";
import {
  MIN_PASSWORD_LENGTH,
  validatePasswordStrength,
  checkLeakedPasswordKAnonymity,
} from "@/lib/passwordSecurity";

export function AuthPage() {
  const { t } = useLanguage();
  const router = useRouter();
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState<"tecnico" | "contribuidor" | "consumidor">("consumidor");
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    // Guardar el modo de vista seleccionado para que la sesión lo inicie con él
    if (typeof window !== "undefined") {
      window.localStorage.setItem("solertis.workspace_mode", selectedRole);
      window.localStorage.removeItem("solertis.active_role");
    }

    const redirectToReturnPath = () => {
      if (typeof window === "undefined") return;
      const raw = new URLSearchParams(window.location.search).get("returnTo");
      if (raw && raw.startsWith("/") && !raw.startsWith("//")) {
        router.replace(raw);
      }
    };

    try {
      if (isLogin) {
        // Iniciar sesión
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInError) throw signInError;
        redirectToReturnPath();
      } else {
        // Mitigación compensatoria DT29: fortaleza mínima + HIBP k-anonymity SHA-1 en registro
        const strength = validatePasswordStrength(password);
        if (!strength.valid) {
          setError(t("auth.passwordPolicyError"));
          return;
        }

        const hibp = await checkLeakedPasswordKAnonymity(password);
        if (hibp.compromised) {
          setError(t("auth.passwordLeakedError"));
          return;
        }

        // Crear cuenta
        const { error: signUpError } = await supabase.auth.signUp({
          email,
          password,
        });
        if (signUpError) throw signUpError;
        
        // Supabase por defecto puede requerir confirmación por email. 
        // Mostramos un aviso amigable por si acaso.
        setError("Registro exitoso. Si no se inicia automáticamente, por favor verifica tu correo para confirmar tu cuenta.");
      }
    } catch (err: any) {
      setError(err.message || "Ha ocurrido un error en la autenticación");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="dot-background relative flex min-h-screen flex-col items-center justify-center bg-[#050506] px-4 py-12 scanlines">
      {/* Glow effects */}
      <div className="absolute top-1/4 left-1/2 h-[300px] w-[300px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--accent-cyan)]/10 blur-[120px] pointer-events-none" />
      <div className="absolute bottom-1/4 left-1/3 h-[250px] w-[250px] rounded-full bg-[var(--accent-violet)]/10 blur-[100px] pointer-events-none" />

      {/* Main Container */}
      <div className="relative w-full max-w-md border border-white/5 bg-[#0f0f12]/90 p-8 shadow-[0_0_50px_rgba(0,0,0,0.8)] backdrop-blur-md">
        {/* Neon Top Border Accent */}
        <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-[var(--accent-cyan)] to-transparent opacity-80" />
        
        {/* Corner brackets for cyberpunk aesthetic */}
        <div className="absolute -left-px -top-px h-2 w-2 border-t-2 border-l-2 border-[var(--accent-cyan)]" />
        <div className="absolute -right-px -top-px h-2 w-2 border-t-2 border-r-2 border-[var(--accent-cyan)]" />
        <div className="absolute -left-px -bottom-px h-2 w-2 border-b-2 border-l-2 border-[var(--accent-cyan)]" />
        <div className="absolute -right-px -bottom-px h-2 w-2 border-b-2 border-r-2 border-[var(--accent-cyan)]" />

        {/* Brand / Title */}
        <div className="mb-8 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center border border-[var(--accent-cyan)]/30 bg-black/50">
            <span className="pixel text-lg text-[var(--accent-cyan)]">SL</span>
          </div>
          <h1 className="pixel-clean text-lg font-bold tracking-widest text-[var(--accent-cyan)] mb-1">
            SOLERTIS
          </h1>
          <p className="mono text-[9px] uppercase tracking-widest text-white/40">
            {t("auth.subtitle")}
          </p>
        </div>

        {/* Tab switcher */}
        <div className="mb-6 flex border-b border-white/10 p-0.5">
          <button
            type="button"
            onClick={() => {
              setIsLogin(true);
              setError(null);
            }}
            className={`mono w-1/2 py-2.5 text-center text-[10px] uppercase tracking-wider transition-all ${
              isLogin
                ? "border-b border-[var(--accent-cyan)] text-[var(--accent-cyan)] bg-[var(--accent-cyan)]/5 font-bold"
                : "text-white/40 hover:text-white/80"
            }`}
          >
            {t("auth.loginTab")}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsLogin(false);
              setError(null);
            }}
            className={`mono w-1/2 py-2.5 text-center text-[10px] uppercase tracking-wider transition-all ${
              !isLogin
                ? "border-b border-[var(--accent-cyan)] text-[var(--accent-cyan)] bg-[var(--accent-cyan)]/5 font-bold"
                : "text-white/40 hover:text-white/80"
            }`}
          >
            {t("auth.registerTab")}
          </button>
        </div>

        {/* Error / Alert box */}
        {error && (
          <div className={`mb-6 border p-3.5 flex items-start gap-3 ${
            error.includes("exitoso") 
              ? "border-[var(--accent-green)]/30 bg-[var(--accent-green)]/5 text-[var(--accent-green)]" 
              : "border-[var(--accent-red)]/30 bg-[var(--accent-red)]/5 text-[var(--accent-red)]"
          }`}>
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="mono text-[10px] leading-relaxed uppercase tracking-wider">
              {error}
            </div>
          </div>
        )}

        {/* Auth Form */}
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Email input */}
          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="mono text-[9px] uppercase tracking-widest text-white/45 block font-semibold">
              {t("auth.emailLabel")}
            </label>
            <div className="relative group">
              <div className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-white/30 group-focus-within:text-[var(--accent-cyan)]">
                <Mail className="h-3.5 w-3.5" />
              </div>
              <input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="usuario@solertis.io"
                className="mono w-full border border-white/10 bg-black/40 py-2.5 pl-10 pr-4 text-[11px] text-[var(--accent-cyan)] placeholder:text-white/20 focus:border-[var(--accent-cyan)]/60 focus:bg-[var(--accent-cyan)]/[0.02] focus:outline-none transition-all uppercase"
              />
            </div>
          </div>

          {/* Password input */}
          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="mono text-[9px] uppercase tracking-widest text-white/45 block font-semibold">
              {t("auth.passwordLabel")}
            </label>
            <div className="relative group">
              <div className="absolute inset-y-0 left-0 flex items-center pl-3.5 pointer-events-none text-white/30 group-focus-within:text-[var(--accent-cyan)]">
                <KeyRound className="h-3.5 w-3.5" />
              </div>
              <input
                id="auth-password"
                name="password"
                type={showPassword ? "text" : "password"}
                required
                minLength={isLogin ? undefined : MIN_PASSWORD_LENGTH}
                autoComplete={isLogin ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="mono w-full border border-white/10 bg-black/40 py-2.5 pl-10 pr-10 text-[11px] text-[var(--accent-cyan)] placeholder:text-white/20 focus:border-[var(--accent-cyan)]/60 focus:bg-[var(--accent-cyan)]/[0.02] focus:outline-none transition-all"
              />
              <button
                type="button"
                aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
                onClick={() => setShowPassword(!showPassword)}
                className="absolute inset-y-0 right-0 flex items-center pr-3 text-white/30 hover:text-white"
              >
                {showPassword ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
            {!isLogin && (
              <span className="mono block text-[8px] text-white/35">
                {t("auth.passwordHint")}
              </span>
            )}
          </div>

          {/* Role selector for session */}
          <div className="space-y-2">
            <span id="auth-role-label" className="mono text-[9px] uppercase tracking-widest text-white/45 block font-semibold">
              {t("auth.roleLabel")}
            </span>
            <div role="group" aria-labelledby="auth-role-label" className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setSelectedRole("consumidor")}
                className={`mono py-2.5 text-center text-[9px] uppercase tracking-wider border transition-all ${
                  selectedRole === "consumidor"
                    ? "border-[var(--accent-violet)] bg-[var(--accent-violet)]/15 text-[var(--accent-violet)] font-bold"
                    : "border-white/10 text-white/40 hover:text-white/60"
                }`}
              >
                {t("auth.role.consumidor")}
              </button>
              <button
                type="button"
                onClick={() => setSelectedRole("tecnico")}
                className={`mono py-2.5 text-center text-[9px] uppercase tracking-wider border transition-all ${
                  selectedRole === "tecnico"
                    ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)] font-bold"
                    : "border-white/10 text-white/40 hover:text-white/60"
                }`}
              >
                {t("auth.role.tecnico")}
              </button>
              <button
                type="button"
                onClick={() => setSelectedRole("contribuidor")}
                className={`mono py-2.5 text-center text-[9px] uppercase tracking-wider border transition-all ${
                  selectedRole === "contribuidor"
                    ? "border-[var(--accent-green)] bg-[var(--accent-green)]/15 text-[var(--accent-green)] font-bold"
                    : "border-white/10 text-white/40 hover:text-white/60"
                }`}
              >
                {t("auth.role.contribuidor")}
              </button>
            </div>
            <span className="mono mt-1 block text-[8px] text-white/30 text-center">
              {t("auth.roleHint")}
            </span>
          </div>

          {/* Terms checkbox (solo registro) */}
          {!isLogin && (
            <div className="flex items-start gap-3">
              <Checkbox
                id="accept-terms"
                checked={acceptedTerms}
                onCheckedChange={(checked) => setAcceptedTerms(checked === true)}
                className="mt-0.5 data-[state=checked]:bg-[var(--accent-cyan)] data-[state=checked]:border-[var(--accent-cyan)] border-white/20"
              />
              <label htmlFor="accept-terms" className="mono text-[9px] leading-relaxed text-white/50 cursor-pointer select-none">
                {t("auth.acceptTermsPrefix")}
                <button
                  type="button"
                  onClick={() => router.push("/terminos")}
                  className="text-[var(--accent-cyan)] hover:underline underline-offset-2"
                >
                  {t("auth.acceptTermsLink")}
                </button>
                {t("auth.acceptTermsAnd")}
                <button
                  type="button"
                  onClick={() => router.push("/terminos")}
                  className="text-[var(--accent-cyan)] hover:underline underline-offset-2"
                >
                  {t("auth.acceptDpaLink")}
                </button>
                .
              </label>
            </div>
          )}

          {/* Submit button */}
          <button
            type="submit"
            disabled={loading || (!isLogin && !acceptedTerms)}
            className="btn-cyber w-full py-3 text-center mono text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 select-none disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {loading ? (
              <span className="pulse-dot h-2 w-2 rounded-full bg-black shrink-0" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-black" />
            )}
            {loading 
              ? t("auth.processing")
              : isLogin 
                ? t("auth.loginButton")
                : t("auth.registerButton")
            }
          </button>
        </form>

        {/* Legal links */}
        <div className="mt-6 text-center">
          <button
            type="button"
            onClick={() => router.push("/terminos")}
            className="mono text-[8px] uppercase tracking-widest text-white/30 hover:text-[var(--accent-cyan)] transition-colors inline-flex items-center gap-1"
          >
            <ExternalLink className="h-3 w-3" />
            {t("auth.termsDpaLink")}
          </button>
        </div>

        {/* Secure disclaimer */}
        <div className="mt-4 border-t border-white/5 pt-4 text-center">
          <p className="mono text-[8px] uppercase tracking-widest text-white/25">
            {t("auth.securityFooter")}
          </p>
        </div>
      </div>
    </div>
  );
}
