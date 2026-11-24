// What the page gets told about its Content-Security-Policy being violated.
window.violations = [];
document.addEventListener('securitypolicyviolation', (e) => window.violations.push(`${e.disposition} ${e.violatedDirective} ${String(e.blockedURI).slice(0, 40)}`));
