"use client";

import { useState, useEffect } from "react";
import {
  getRegistry,
  onRegistryChange,
  loadRegistry,
  getProviderOptions,
  getProviderModelIds,
  getEmbeddingModelIds,
  getEmbeddingProviders,
  type RegistryResponse,
  type RegistryProviderOption,
} from "@/data/modelRegistry";

function useRegistrySubscription(): void {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const unsubscribe = onRegistryChange(() => setVersion((v) => v + 1));
    void loadRegistry();
    return unsubscribe;
  }, []);
}

export function useRegistry(): RegistryResponse {
  useRegistrySubscription();
  return getRegistry();
}

export function useProviderOptions(): RegistryProviderOption[] {
  useRegistrySubscription();
  return getProviderOptions();
}

export function useProviderModelIds(): Record<string, string[]> {
  useRegistrySubscription();
  return getProviderModelIds();
}

export function useEmbeddingModelIds(): Record<string, string[]> {
  useRegistrySubscription();
  return getEmbeddingModelIds();
}

export function useEmbeddingProviders(): RegistryProviderOption[] {
  useRegistrySubscription();
  return getEmbeddingProviders();
}
