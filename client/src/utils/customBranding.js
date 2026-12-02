const CUSTOM_BRANDING_BY_EMAIL = {
  'kiku08325@gmail.com': {
    appTitle: "Kiku's Custom ChatterAI",
    subtitle: "Kiku's Personal AI Chat Space",
    welcomeHeading: "Welcome to Kiku's Custom ChatterAI",
    isCustom: true,
    canCreatePersonalRoom: true
  },
  'dadhichshubham32@gmail.com': {
    appTitle: "Shubham's Custom ChatterAI",
    subtitle: "Shubham's Personal AI Chat Space",
    welcomeHeading: "Welcome to Shubham's Custom ChatterAI",
    isCustom: true,
    canCreatePersonalRoom: true
  }
};

const DEFAULT_BRANDING = {
  appTitle: 'ChatterAI',
  subtitle: 'Real-time AI Chat Platform',
  welcomeHeading: null,
  isCustom: false,
  canCreatePersonalRoom: false
};

export const getCustomBranding = (email) => {
  if (!email || typeof email !== 'string') return DEFAULT_BRANDING;
  return CUSTOM_BRANDING_BY_EMAIL[email.trim().toLowerCase()] || DEFAULT_BRANDING;
};
