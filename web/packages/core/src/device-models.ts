import { APPLE_MODELS } from "./apple-models";

/** Apple hardware by its marketing name; any other model reads as its client reported it. */
export const modelName = (model: string) =>
  Object.hasOwn(APPLE_MODELS, model) ? APPLE_MODELS[model] : model;

// An Apple simulator reports its host's architecture, an Android emulator its SDK image.
export const simulated = (model: string) =>
  /^(arm64|x86_64)$|sdk_gphone|Android SDK built for|Emulator/i.test(model);
