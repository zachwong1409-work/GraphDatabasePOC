try { var t = localStorage.getItem('tl-theme'); if (t) document.documentElement.dataset.theme = t; } catch (e) { /* storage blocked */ }
