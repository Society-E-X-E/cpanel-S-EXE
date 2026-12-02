const SOCIAL_LINKS = [
  {
    label: "GitHub",
    href: "https://github.com/Society-E-X-E",
    icon: "fa-github",
  },
  {
    label: "LinkedIn",
    href: "https://www.linkedin.com/in/ahidroidev",
    icon: "fa-linkedin",
  },
  {
    label: "Facebook",
    href: "https://www.facebook.com/societyexe",
    icon: "fa-facebook",
  },
];

export default function Footer() {
  return (
    <footer id="contact" className="workspace-footer">
      <div className="footer-inner">
        <div className="footer-brand">
          <a href="/dashboard" className="footer-brand-lockup">
            <img
              src="/assets/images/wordmark/logo-wordmark-for-dark-backgrounds.svg"
              alt="Society . E X E"
              width="204"
              height="35"
            />
          </a>
          <p>© {new Date().getFullYear()} Society . E X E </p>
          <p className="footer-tagline">
            Secure by Design. · Verifiable Trust.
          </p>
        </div>
        <address className="footer-contact-links">
          <a href="mailto:Info@society-exe.site">
            <i className="fa-solid fa-envelope" aria-hidden="true" />
            Info@society-exe.site
          </a>
          <a href="https://wa.me/573223213752">
            <i className="fa-brands fa-whatsapp" aria-hidden="true" />
            WhatsApp Business
          </a>
        </address>
        <div className="footer-navigation">
          <nav aria-label="Redes sociales">
            <ul className="footer-social-links">
              {SOCIAL_LINKS.map(({ label, href, icon }) => (
                <li key={label}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={label}
                  >
                    <i className={`fa-brands ${icon}`} aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <nav aria-label="Información legal" className="footer-legal-links">
            <a href="/terms">Términos</a>
            <span aria-hidden="true">·</span>
            <a href="/privacy">Privacidad</a>
          </nav>
        </div>
      </div>
    </footer>
  );
}
