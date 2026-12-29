import { EntryTypedFieldEmbedded } from '../Entry.js';
import { WeekdaysFieldBehavior } from '../../../fields/types/WeekdaysFieldBehavior.js';

/** One semantic Field owner; canonical decoding and validation stay in its Behavior. */
export class WeekdaysFieldEmbedded extends EntryTypedFieldEmbedded {
  protected override createBehavior(): WeekdaysFieldBehavior {
    return new WeekdaysFieldBehavior();
  }
}
