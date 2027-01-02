// Apply the saved color scheme before the stylesheet and React are loaded.
try {
  const mode = localStorage.getItem('armilore_theme');
  if (
    mode === 'dark' ||
    (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  ) {
    document.documentElement.classList.add('dark');
    document.documentElement.style.colorScheme = 'dark';
  }
} catch {}
