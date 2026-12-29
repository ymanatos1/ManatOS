import { EntryTypedFieldEmbedded } from '../Entry.js';
import { TimeFieldBehavior } from '../../../fields/types/TimeFieldBehavior.js';

/** One semantic Field owner; canonical decoding and validation stay in its Behavior. */
export class TimeFieldEmbedded extends EntryTypedFieldEmbedded {
  protected override createBehavior(): TimeFieldBehavior {
    return new TimeFieldBehavior();
  }
}
