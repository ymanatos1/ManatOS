import { resolveMetadataText } from '@manatos/shared/modern';
import { escapeHtml } from '../../rendering/html.js';

export interface FooterOptions {
  companyShortName: string;
  companyName: string;
  versionLabel: string;
  interactive?: boolean;
  language?: 'EN' | 'EL';
}

export function renderFooter(options: FooterOptions): string {
  return `
    <footer class="corporate-footer">
      <div class="footer-brand">
        <strong>${escapeHtml(options.companyShortName)}</strong>
        <span>© ${new Date().getFullYear()} ${escapeHtml(options.companyName)}</span>
      </div>

      <div class="footer-links">
        ${
          options.interactive === false
            ? ''
            : `<a href="/company">${resolveMetadataText('@UIS.ShellCompany', options.language ?? 'EN')}</a><a href="/privacy">${resolveMetadataText('@UIS.ShellPrivacy', options.language ?? 'EN')}</a><a href="/terms">${resolveMetadataText('@UIS.ShellTerms', options.language ?? 'EN')}</a><a href="#">${resolveMetadataText('@UIS.ShellContact', options.language ?? 'EN')}</a>`
        }
        <span class="footer-version">${escapeHtml(options.versionLabel)}</span>
      </div>
    </footer>
  `;
}
