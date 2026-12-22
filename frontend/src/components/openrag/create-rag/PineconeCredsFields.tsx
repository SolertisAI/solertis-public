"use client";

import { Cloud, Link } from "lucide-react";
import { useCreateRag } from "@/context/CreateRagContext";
import { useLanguage } from "@/context/LanguageContext";
import { Field, InputGroup, CyberInput } from "./FormPrimitives";

export function PineconeCredsFields() {
  const { form, setForm } = useCreateRag();
  const { t } = useLanguage();
  return (
    <div className="flex max-w-2xl flex-col gap-8">
      {/* Pinecone API Key */}
      <Field label={t("create.creds.pineconeApiKey")} icon={Cloud}>
        <InputGroup className="flex items-center gap-3">
          <Cloud className="h-5 w-5 opacity-70 text-[var(--accent-cyan)]" />
          <CyberInput
            type="password"
            value={form.pineconeApiKey}
            onChange={(v) => setForm((f) => ({ ...f, pineconeApiKey: v }))}
            placeholder="pcsk_xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
            mono
            className="text-sm"
            required
          />
        </InputGroup>
        <span className="mono mt-2 block text-[9px] text-white/30">
          {t("create.creds.pineconeApiKeyHint")
            .replace("{linkStart}", "")
            .replace("{linkEnd}", "")}
          {" "}
          <a
            href="https://app.pinecone.io/organizations/-/keys"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:text-[var(--accent-cyan)]"
          >
            Pinecone Console → API Keys
          </a>
          .
        </span>
      </Field>

      {/* Pinecone Index Host */}
      <Field label={t("create.creds.pineconeIndexHost")} icon={Link}>
        <InputGroup className="flex items-center gap-3">
          <Link className="h-5 w-5 opacity-70 text-[var(--accent-cyan)]" />
          <CyberInput
            type="text"
            value={form.pineconeIndexHost}
            onChange={(v) => setForm((f) => ({ ...f, pineconeIndexHost: v }))}
            placeholder="my-index-abc123.svc.pinecone.io"
            mono
            className="text-sm"
            required
          />
        </InputGroup>
        <span className="mono mt-2 block text-[9px] text-white/30">
          {t("create.creds.pineconeIndexHostHint")
            .replace("{linkStart}", "")
            .replace("{linkEnd}", "")}
          {" "}
          <a
            href="https://app.pinecone.io"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:text-[var(--accent-cyan)]"
          >
            Pinecone Console → Indexes
          </a>{" "}
          → selecciona tu índice → Host.
        </span>
      </Field>
    </div>
  );
}
