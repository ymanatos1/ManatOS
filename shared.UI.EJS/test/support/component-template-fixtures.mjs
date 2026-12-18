/** Cross-platform test fixture loader for the original EJS component HTML templates. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Recognize a template by path segments, not OS-specific separators. */
export function isComponentTemplatePath(path) {
  const segments = path.split(/[\\/]/);
  return segments.at(-2) === 'templates' && segments.at(-1)?.endsWith('.html') === true;
}

export function collectComponentTemplates(root) {
  const templates = new Map();
  function visit(dir) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) visit(path);
      else if (item.isFile() && isComponentTemplatePath(path)) {
        templates.set(item.name.slice(0, -5), readFileSync(path, 'utf8'));
      }
    }
  }
  visit(root);
  return templates;
}
