// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { refreshMultilingualElements } from '../src/rendering/multilingual.js';

describe('EJS1 qualified multilingual annotations', () => {
  it('resolves qualified UIS and SETTINGS references without changing embedded controls', () => {
    const host = document.createElement('section');
    host.innerHTML = `
      <button type="button" data-multilingual-title="@UIS.PictureDeletePicture">
        <i class="bi bi-trash" aria-hidden="true"></i>
        <span data-multilingual-text="@UIS.PictureDeletePicture"></span>
      </button>
      <input data-multilingual-placeholder="@SETTINGS.StorageConnectionVerification" value="retained" />
    `;
    const icon = host.querySelector('i');
    const input = host.querySelector('input')!;
    refreshMultilingualElements(host, 'EL');
    expect(host.querySelector('button')?.title).toBe('Διαγραφή εικόνας');
    expect(host.querySelector('span')?.textContent).toBe('Διαγραφή εικόνας');
    expect(input.placeholder).toBe('Έλεγχος σύνδεσης');
    expect(input.value).toBe('retained');
    expect(host.querySelector('i')).toBe(icon);
    refreshMultilingualElements(host, 'EN');
    expect(host.querySelector('span')?.textContent).toBe('Delete picture');
    expect(host.querySelector('i')).toBe(icon);
  });

  it('keeps bare @CM annotation semantics and unknown identifiers unchanged', () => {
    const host = document.createElement('div');
    host.innerHTML = `<span data-multilingual-text="Save"></span><span data-multilingual-text="@UIS.UnknownKey"></span>`;
    refreshMultilingualElements(host, 'EL');
    const spans = host.querySelectorAll('span');
    expect(spans[0]?.textContent).toBe('Αποθήκευση');
    expect(spans[1]?.textContent).toBe('@UIS.UnknownKey');
  });
  it('never destroys children when a legacy annotation targets a composite element', () => {
    const host = document.createElement('section');
    host.innerHTML = `<button data-multilingual-text="@UIS.ReferenceSelectEntry"><i></i><span>Retain</span></button>`;
    const button = host.querySelector('button')!;
    const icon = button.querySelector('i');
    const label = button.querySelector('span');
    refreshMultilingualElements(host, 'EL');
    expect(button.querySelector('i')).toBe(icon);
    expect(button.querySelector('span')).toBe(label);
    expect(label?.textContent).toBe('Retain');
  });
});
