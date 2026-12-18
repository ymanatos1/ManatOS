import { EN_TEXT } from './en.js';

/** ManatOS metadata text catalogue. Source-owned, shared by API and UI builds. */
export const CO_TEXT = {
  'domain.companyPlatform.shortName.ManatOS': { EN: 'ManatOS', EL: 'ManatOS' },
  'domain.companyPlatform.title.ASemanticFoundationForBusinessPlatforms': {
    EN: 'A semantic foundation for business platforms and applications',
    EL: 'Σημασιολογική βάση για επιχειρησιακές πλατφόρμες και εφαρμογές',
  },
  'domain.companyPlatform.text.Users': { EN: 'Users', EL: 'Χρήστες' },
  'domain.companyPlatform.text.Principals':
    EN_TEXT['manatos.principals.principals.pluralLabel.Principals'],
  'domain.companyPlatform.text.Configuration': { EN: 'Configuration', EL: 'Παραμετροποίηση' },
  'domain.companyPlatform.text.Configuration.2': { EN: 'Configuration', EL: 'Παραμετροποίηση' },
  'domain.companyPlatform.text.Licenses':
    EN_TEXT['manatos.licensing.licenses.pluralLabel.Licenses'],
  'domain.companyPlatform.text.Company': { EN: 'Company', EL: 'Εταιρεία' },
  'domain.companyPlatform.text.Help': { EN: 'Help', EL: 'Βοήθεια' },
  'Company.Name': { EN: 'ManatOS Operational Solutions', EL: 'ManatOS Operational Solutions' },
  'Company.Description': {
    EN: 'We build semantic business application platforms on reusable Application Foundations',
    EL: 'Αναπτύσσουμε σημασιολογικές πλατφόρμες επιχειρησιακών εφαρμογών πάνω σε επαναχρησιμοποιήσιμες βάσεις εφαρμογών',
  },
  'Home.Eyebrow': {
    EN: 'ManatOS semantic application foundation',
    EL: 'Σημασιολογική βάση εφαρμογών ManatOS',
  },
  'Home.Title': {
    EN: 'A semantic foundation for business platforms and applications',
    EL: 'Σημασιολογική βάση για επιχειρησιακές πλατφόρμες και εφαρμογές',
  },
  'Home.Description': {
    EN: 'Turn business models, relationships, rules, permissions and application behavior into governed metadata that its runtime can execute consistently across applications.',
    EL: 'Μετατρέψτε επιχειρησιακά μοντέλα, σχέσεις, κανόνες, δικαιώματα και συμπεριφορά εφαρμογών σε ελεγχόμενα μεταδεδομένα, τα οποία το περιβάλλον εκτέλεσης εφαρμόζει με συνέπεια σε όλες τις εφαρμογές.',
  },
  'Branding.Tagline': {
    EN: 'ManatOS — the operational platform for ManatOS applications.',
    EL: 'ManatOS — η επιχειρησιακή πλατφόρμα για εφαρμογές ManatOS.',
  },
  'Navigation.Account': { EN: 'Account', EL: 'Λογαριασμός' },
  'Navigation.OpenAccount': { EN: 'Open your account', EL: 'Άνοιγμα λογαριασμού' },
  'Navigation.Administration': { EN: 'Administration', EL: 'Διαχείριση' },
  'Navigation.OpenAdministration': { EN: 'Open administration', EL: 'Άνοιγμα διαχείρισης' },
  'Navigation.ManageUsers': { EN: 'Manage users', EL: 'Διαχείριση χρηστών' },
  'Navigation.ManagePrincipals': {
    EN: `Manage ${EN_TEXT['manatos.principals.principals.pluralLabel.Principals'].EN.toLowerCase()} and organizations`,
    EL: `Διαχείριση ${EN_TEXT['manatos.principals.principals.pluralLabel.PrincipalsGenitive'].EL.toLowerCase()} και οργανισμών`,
  },
  'Navigation.SystemSettings': { EN: 'System settings', EL: 'Ρυθμίσεις συστήματος' },
  'Navigation.ManageSystemSettings': {
    EN: 'Manage system settings',
    EL: 'Διαχείριση ρυθμίσεων συστήματος',
  },
  'Navigation.OpenConfiguration': { EN: 'Open configuration', EL: 'Άνοιγμα παραμετροποίησης' },
  'Navigation.ManageSystemConfiguration': {
    EN: 'Manage system configuration',
    EL: 'Διαχείριση παραμετροποίησης συστήματος',
  },
  'Navigation.ExternalAuthentication': {
    EN: 'External authentication',
    EL: 'Εξωτερική ταυτοποίηση',
  },
  'Navigation.ManageExternalAuthenticationProviders': {
    EN: 'Manage external authentication providers',
    EL: 'Διαχείριση εξωτερικών παρόχων ταυτοποίησης',
  },
  'Navigation.ManageLicenses': {
    EN: `Manage ${EN_TEXT['manatos.licensing.licenses.pluralLabel.Licenses'].EN.toLowerCase()}`,
    EL: `Διαχείριση ${EN_TEXT['manatos.licensing.licenses.pluralLabel.LicensesGenitive'].EL.toLowerCase()}`,
  },
  'Navigation.Preferences': { EN: 'Preferences', EL: 'Προτιμήσεις' },
  'Navigation.OpenPreferences': {
    EN: 'Open website user preferences',
    EL: 'Άνοιγμα προτιμήσεων χρήστη',
  },
  'Navigation.Logout': { EN: 'Logout', EL: 'Αποσύνδεση' },
  'Navigation.SignOut': { EN: 'Sign out', EL: 'Αποσύνδεση από την εφαρμογή' },
  'Navigation.Home': { EN: 'Home', EL: 'Αρχική' },
  'Navigation.OpenHome': { EN: 'Open the home page', EL: 'Άνοιγμα αρχικής σελίδας' },
  'Navigation.AboutManatOS': { EN: 'About ManatOS', EL: 'Σχετικά με το ManatOS' },
  'Navigation.Resources': { EN: 'Resources', EL: 'Πόροι' },
  'Navigation.OpenResources': { EN: 'Open resources', EL: 'Άνοιγμα πόρων' },
  'Navigation.ApiSwagger': { EN: 'API / Swagger', EL: 'API / Swagger' },
  'Navigation.OpenApiSwagger': {
    EN: 'Open the API / Swagger documentation',
    EL: 'Άνοιγμα τεκμηρίωσης API / Swagger',
  },
  'Navigation.OpenHelpResources': { EN: 'Open help resources', EL: 'Άνοιγμα πόρων βοήθειας' },
  'Navigation.AboutSite': { EN: 'About this site', EL: 'Σχετικά με τον ιστότοπο' },
} as const;
