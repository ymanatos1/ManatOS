import { Component } from '@angular/core';
import { EntryFieldRendererBase } from '../EntryFieldRendererBase';
import { FieldControlShell } from '../FieldControlShell';
import { NativeFieldInteraction } from '../NativeFieldInteraction';

/** A clock text input preserves explicit 24:00 and invalid edits for shared validation. */
@Component({
  selector: 'manatos-time-field',
  standalone: true,
  imports: [FieldControlShell, NativeFieldInteraction],
  templateUrl: './TimeField.html',
})
export class TimeField extends EntryFieldRendererBase {}
