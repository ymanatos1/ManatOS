import { allManatOSObjectDeclarations } from '../subsystems/object-catalogue.js';
import type { SysBOUIMetadata } from './types.js';

/** Legacy/compatibility UI registry derived from the canonical subsystem contributions. */
export const allSysBOUIMetadata: Readonly<Record<string, SysBOUIMetadata>> = Object.freeze(
  Object.fromEntries(
    Object.entries(allManatOSObjectDeclarations)
      .filter(([, declaration]) => declaration.uiMetadata !== undefined)
      .map(([key, declaration]) => [key, declaration.uiMetadata!]),
  ),
);
