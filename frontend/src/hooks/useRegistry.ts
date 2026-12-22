"use client";

import { useState, useEffect } from "react";
import {
  getRegistry,
  onRegistryChange,
  getProviderOptions,
  getProviderModelIds,
  getEmbeddingModelIds,
  getEmbeddingProviders,
  type RegistryResponse,
  type RegistryProviderOption,
} from "@/data/modelRegistry";

export function useRegistry(): RegistryResponse {
  const [version, setVersion] = useState(0);
  useEffect(() => onRegistryChange(() => setVersion(v => v + 1)), []);
  return getRegistry();
}

export function useProviderOptions(): RegistryProviderOption[] {
  const [_v, setVersion] = useState(0);
  useEffect(() => onRegistryChange(() => setVersion(v => v + 1)), []);
  return getProviderOptions();
}

export function useProviderModelIds(): Record<string, string[]> {
  const [_v, setVersion] = useState(0);
  useEffect(() => onRegistryChange(() => setVersion(v => v + 1)), []);
  return getProviderModelIds();
}

export function useEmbeddingModelIds(): Record<string, string[]> {
  const [_v, setVersion] = useState(0);
  useEffect(() => onRegistryChange(() => setVersion(v => v + 1)), []);
  return getEmbeddingModelIds();
}

export function useEmbeddingProviders(): RegistryProviderOption[] {
  const [_v, setVersion] = useState(0);
  useEffect(() => onRegistryChange(() => setVersion(v => v + 1)), []);
  return getEmbeddingProviders();
}
