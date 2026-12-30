// Apply the saved color scheme before the stylesheet and React are loaded.
try {
  if (localStorage.getItem('armilore_theme') === 'dark') {
    document.documentElement.classList.add('dark');
    document.documentElement.style.colorScheme = 'dark';
  }
} catch {}
