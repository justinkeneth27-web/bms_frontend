try {
  if (localStorage.getItem('brgy_dark_mode') === 'true') {
    document.documentElement.classList.add('dark');
  }
} catch {
  // Storage may be unavailable in private or restricted browsing contexts.
}
