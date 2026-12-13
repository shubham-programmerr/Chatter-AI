const DEFAULT_APP_TITLE = 'ChatterAI';
const DEFAULT_SUBTITLE = 'Real-time AI Chat Platform';

const CUSTOM_BRANDING_BY_EMAIL = {
  'kiku08325@gmail.com': {
    appTitle: DEFAULT_APP_TITLE,
    subtitle: DEFAULT_SUBTITLE,
    welcomeHeading: "Welcome to Kiku's Custom ChatterAI",
    isCustom: true,
    canCreatePersonalRoom: true
  },
  'dadhichshubham32@gmail.com': {
    appTitle: DEFAULT_APP_TITLE,
    subtitle: DEFAULT_SUBTITLE,
    welcomeHeading: "Welcome to Jay's Custom ChatterAI",
    isCustom: true,
    canCreatePersonalRoom: true
  }
};

const DEFAULT_BRANDING = {
  appTitle: DEFAULT_APP_TITLE,
  subtitle: DEFAULT_SUBTITLE,
  welcomeHeading: null,
  isCustom: false,
  canCreatePersonalRoom: false
};

export const getCustomBranding = (email) => {
  if (!email || typeof email !== 'string') return DEFAULT_BRANDING;
  return CUSTOM_BRANDING_BY_EMAIL[email.trim().toLowerCase()] || DEFAULT_BRANDING;
};
