import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Footer from "../../app/components/Footer";

test("matches the main site's social links without the contact callout", () => {
  const markup = renderToStaticMarkup(<Footer />);

  expect(markup).toContain('href="https://github.com/Society-E-X-E"');
  expect(markup).toContain('href="https://www.linkedin.com/in/ahidroidev"');
  expect(markup).toContain('href="https://www.facebook.com/societyexe"');
  expect(markup).toContain("Secure by Design.");
  expect(markup).toContain("Verifiable Trust.");
  expect(markup).not.toContain("Contactar a Society");
  expect(markup).not.toContain("t.me/society_exe");
});
