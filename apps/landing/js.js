// Before the first paint: what the style sheet hides until site.js reveals it. A file of
// its own, so the page needs no inline script and its policy can refuse them all.
document.documentElement.classList.add('js');
