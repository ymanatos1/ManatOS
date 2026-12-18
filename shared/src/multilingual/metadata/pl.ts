import { PANOPTES_PL_TEXT } from './platforms/panoptes/pl.js';
/** ManatOS metadata text catalogue. Source-owned, shared by API and UI builds. */
export const PL_TEXT = {
  ...PANOPTES_PL_TEXT,
  'platforms.protocrm.platform.title.Customer360': {
    EN: 'Customer 360°',
    EL: 'Ενιαία εικόνα πελάτη 360°',
  },
  'platforms.protocrm.platform.description.UnifiedCustomerViewAcrossContactsOrganizations': {
    EN: 'Unified customer view across contacts, organizations and interactions.',
    EL: 'Ενοποιημένη εικόνα πελάτη από επαφές, οργανισμούς και αλληλεπιδράσεις.',
  },
  'platforms.protocrm.platform.title.Opportunities': { EN: 'Opportunities', EL: 'Ευκαιρίες' },
  'platforms.protocrm.platform.description.TrackPipelineManageOpportunitiesAndSupport': {
    EN: 'Track pipeline, manage opportunities and support business growth.',
    EL: 'Παρακολουθήστε τη ροή πωλήσεων, διαχειριστείτε ευκαιρίες και υποστηρίξτε την επιχειρηματική ανάπτυξη.',
  },
  'platforms.protocrm.platform.title.Activities': { EN: 'Activities', EL: 'Δραστηριότητες' },
  'platforms.protocrm.platform.description.PlanTasksMeetingsFollowupsAndReminders': {
    EN: 'Plan tasks, meetings, follow-ups and reminders in one place.',
    EL: 'Οργανώστε εργασίες, συναντήσεις, ενέργειες παρακολούθησης και υπενθυμίσεις σε ένα σημείο.',
  },
  'platforms.protocrm.platform.title.Communications': { EN: 'Communications', EL: 'Επικοινωνίες' },
  'platforms.protocrm.platform.description.KeepEmailsCallsAndMessagesConnected': {
    EN: 'Keep emails, calls and messages connected to the customer context.',
    EL: 'Συνδέστε Email, κλήσεις και μηνύματα με το ιστορικό του πελάτη.',
  },
  'platforms.protocrm.platform.title.Documents': { EN: 'Documents', EL: 'Έγγραφα' },
  'platforms.protocrm.platform.description.StoreAndManageDocumentsAndFiles': {
    EN: 'Store and manage documents and files related to your customers.',
    EL: 'Αποθηκεύστε και διαχειριστείτε έγγραφα και αρχεία που αφορούν τους πελάτες σας.',
  },
  'platforms.protocrm.platform.title.Analytics': { EN: 'Analytics', EL: 'Αναλυτικά στοιχεία' },
  'platforms.protocrm.platform.description.TurnRelationshipAndActivityDataInto': {
    EN: 'Turn relationship and activity data into useful reports and insights.',
    EL: 'Μετατρέψτε δεδομένα σχέσεων και δραστηριοτήτων σε χρήσιμες αναφορές και συμπεράσματα.',
  },
  'platforms.protocrm.platform.text.Platform': { EN: 'Platform', EL: 'Πλατφόρμα' },
  'platforms.protocrm.platform.text.Applications': { EN: 'Applications', EL: 'Εφαρμογές' },
  'protoCRM.Description': {
    EN: 'CRM business platform for defining customer relationships, business activity and connected applications on the ManatOS operational platform.',
    EL: 'Επιχειρησιακή πλατφόρμα CRM για τον ορισμό σχέσεων με πελάτες, επιχειρησιακών δραστηριοτήτων και διασυνδεδεμένων εφαρμογών στην πλατφόρμα ManatOS.',
  },
  'protoCRM.About': { EN: 'About the protoCRM platform', EL: 'Σχετικά με την πλατφόρμα protoCRM' },
  'protoCRM.AppsPlayground': { EN: 'Apps Playground', EL: 'Περιβάλλον δοκιμών εφαρμογών' },
  'protoCRM.OpenAppsPlayground': {
    EN: 'Open the Apps Playground',
    EL: 'Άνοιγμα περιβάλλοντος δοκιμών εφαρμογών',
  },
  'protoCRM.ManageApplications': { EN: 'Manage applications', EL: 'Διαχείριση εφαρμογών' },
  'protoCRM.Presentation.Subtitle': {
    EN: 'protoCRM — Customer Relationship Management on ManatOS',
    EL: 'protoCRM — Διαχείριση Πελατειακών Σχέσεων στο ManatOS',
  },
  'protoCRM.Presentation.Intro': {
    EN: 'protoCRM is a CRM platform and ManatOS application built on the ManatOS Application Foundation. It uses configurable business models, relationships and processes to shape customer-focused applications; access remains licensing-controlled, applications can be tested and explored in the Playground, and prepared for independent delivery as they mature.',
    EL: 'Το protoCRM είναι πλατφόρμα CRM και εφαρμογή ManatOS βασισμένη στη βάση εφαρμογών ManatOS. Χρησιμοποιεί παραμετροποιήσιμα επιχειρησιακά μοντέλα, σχέσεις και διαδικασίες για τη δημιουργία εφαρμογών με επίκεντρο τον πελάτη. Η πρόσβαση ελέγχεται μέσω αδειών, οι εφαρμογές μπορούν να δοκιμαστούν στο περιβάλλον δοκιμών και να προετοιμαστούν για ανεξάρτητη διάθεση καθώς εξελίσσονται.',
  },
} as const;
