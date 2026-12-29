import { EN_TEXT } from './en.js';
import { PANOPTES_SS_TEXT } from './platforms/panoptes/ss.js';
/** ManatOS metadata text catalogue. Source-owned, shared by API and UI builds. */
export const SS_TEXT = {
  'manatos.availability.label.Availability': { EN: 'Availability', EL: 'Διαθεσιμότητα' },
  'manatos.availability.description.ReusableAvailability': {
    EN: 'Reusable availability schedules and dated exceptions.',
    EL: 'Επαναχρησιμοποιήσιμα προγράμματα διαθεσιμότητας και χρονικές εξαιρέσεις.',
  },
  ...PANOPTES_SS_TEXT,
  'manatos.auth.label.ExternalAuthenticationProviderType': {
    EN: 'External authentication provider type',
    EL: 'Τύπος εξωτερικού παρόχου ταυτοποίησης',
  },
  'manatos.auth.label.Microsoft': { EN: 'Microsoft', EL: 'Microsoft' },
  'manatos.auth.label.Google': { EN: 'Google', EL: 'Google' },
  'manatos.auth.label.Facebook': { EN: 'Facebook', EL: 'Facebook' },
  'manatos.auth.label.GitHub': { EN: 'GitHub', EL: 'GitHub' },
  'manatos.auth.label.UserRole': { EN: 'User role', EL: 'Ρόλος χρήστη' },
  'manatos.auth.label.Admin': { EN: 'Admin', EL: 'Διαχειριστής' },
  'manatos.auth.label.Superuser': { EN: 'Superuser', EL: 'Υπερχρήστης' },
  'manatos.auth.label.User': { EN: 'User', EL: 'Χρήστης' },
  'manatos.auth.label.Guest': { EN: 'Guest', EL: 'Επισκέπτης' },
  'manatos.auth.label.Auth': { EN: 'Auth', EL: 'Ταυτοποίηση' },
  'manatos.auth.description.AuthenticationUsersInvitationsAndExternalIdentitiesproviders': {
    EN: 'Authentication, users, invitations and external identities/providers.',
    EL: 'Ταυτοποίηση, χρήστες, προσκλήσεις και εξωτερικές ταυτότητες/πάροχοι.',
  },
  'manatos.configuration.label.Platform': { EN: 'Platform', EL: 'Πλατφόρμα' },
  'manatos.systemic.label.Systemic': { EN: 'Systemic', EL: 'Συστημικά' },
  'manatos.systemic.description.Systemic': {
    EN: 'Entities that support system-wide features.',
    EL: 'Οντότητες που υποστηρίζουν λειτουργίες σε όλο το σύστημα.',
  },
  'manatos.configuration.label.Configuration': { EN: 'Configuration', EL: 'Παραμετροποίηση' },
  'manatos.configuration.description.RuntimeApplicationConfigurationAndSystemConfiguration': {
    EN: 'Runtime application configuration and system configuration entities.',
    EL: 'Οντότητες παραμετροποίησης εφαρμογής κατά την εκτέλεση και παραμετροποίησης συστήματος.',
  },
  'manatos.contacts.label.Contacts': { EN: 'Contacts', EL: 'Στοιχεία επικοινωνίας' },
  'manatos.contacts.description.ReusableEmailaddressTelephonenumberAndPostaladdressEntities': {
    EN: 'Reusable email-address, telephone-number and postal-address entities.',
    EL: 'Επαναχρησιμοποιήσιμες οντότητες διευθύνσεων Email, τηλεφωνικών αριθμών και ταχυδρομικών διευθύνσεων.',
  },
  'manatos.licensing.label.LicenseStatus': { EN: 'License status', EL: 'Κατάσταση άδειας' },
  'manatos.licensing.label.Active': { EN: 'Active', EL: 'Ενεργό' },
  'manatos.licensing.label.Suspended': { EN: 'Suspended', EL: 'Σε αναστολή' },
  'manatos.licensing.label.Expired': { EN: 'Expired', EL: 'Έληξε' },
  'manatos.licensing.label.Cancelled': { EN: 'Cancelled', EL: 'Ακυρωμένη' },
  'manatos.licensing.label.Licensing': { EN: 'Licensing', EL: 'Αδειοδότηση' },
  'manatos.licensing.description.LicensesAndLicensingRulescapabilities': {
    EN: 'Licenses and licensing rules/capabilities.',
    EL: 'Άδειες χρήσης και κανόνες/δυνατότητες αδειοδότησης.',
  },
  'manatos.principals.label.PrincipalType':
    EN_TEXT['manatos.principals.principals.label.PrincipalType'],
  'manatos.principals.label.Person': { EN: 'Person', EL: 'Φυσικό πρόσωπο' },
  'manatos.principals.label.Company': { EN: 'Company', EL: 'Εταιρεία' },
  'manatos.principals.label.Group': { EN: 'Group', EL: 'Ομάδα' },
  'manatos.principals.label.System': { EN: 'System', EL: 'Σύστημα' },
  'manatos.principals.label.Principals':
    EN_TEXT['manatos.principals.principals.pluralLabel.Principals'],
  'manatos.principals.description.ReusablePeopleOrganizationsGroupsAndOther': {
    EN: 'Reusable people, organizations, groups and other business/security principals.',
    EL: 'Επαναχρησιμοποιήσιμα πρόσωπα, οργανισμοί, ομάδες και άλλες οντότητες για επιχειρησιακές λειτουργίες και ασφάλεια.',
  },
  'platforms.protocrm.applications.label.Applications': { EN: 'Applications', EL: 'Εφαρμογές' },
  'platforms.protocrm.applications.description.ProtoCRMApplicationDefinitionsAndApplicationdesignCapabilities':
    {
      EN: 'protoCRM application definitions and application-design capabilities.',
      EL: 'Ορισμοί εφαρμογών protoCRM και δυνατότητες σχεδιασμού εφαρμογών.',
    },
} as const;
