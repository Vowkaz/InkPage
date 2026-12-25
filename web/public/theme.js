// Applies the saved theme before the first paint. A file of its own, because the page runs no script written inside it.
try { document.documentElement.dataset.theme = localStorage.getItem('theme') || 'auto' } catch { /* only a convenience */ }
