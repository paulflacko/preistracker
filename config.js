// Nach dem Einrichten des Cloudflare Workers hier dessen Adresse eintragen (ohne / am Ende).
window.PT_CONFIG = {
  WORKER_URL: 'https://preistracker.DEIN-NAME.workers.dev',
  // Repo mit den eigenen Aufzeichnungen (data/…), wird direkt von GitHub gelesen
  REPO: 'paulflacko/preistracker',
  BRANCH: 'main',
};
