document.addEventListener('DOMContentLoaded', () => {
  const navbar = document.querySelector('.navbar');
  const mobileMenuButton = document.getElementById('mobileMenuBtn');
  const mobileNavMenu = document.getElementById('mobileNavMenu');

  function setMobileMenuOpen(isOpen) {
    navbar.classList.toggle('is-menu-open', isOpen);
    mobileMenuButton.setAttribute('aria-expanded', String(isOpen));
    mobileMenuButton.setAttribute('aria-label', isOpen ? 'Menüyü Kapat' : 'Menüyü Aç');
    mobileMenuButton.textContent = isOpen ? '×' : '☰';
  }

  mobileMenuButton.addEventListener('click', () => {
    setMobileMenuOpen(mobileMenuButton.getAttribute('aria-expanded') !== 'true');
  });
  mobileNavMenu.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => setMobileMenuOpen(false));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setMobileMenuOpen(false);
  });
  document.addEventListener('click', (event) => {
    if (!navbar.contains(event.target)) setMobileMenuOpen(false);
  });

  const filterButtons = document.querySelectorAll('#landingMapFilters .filter-pill');
  const mapPins = document.querySelectorAll('.map-pin');

  filterButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      filterButtons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');

      const category = btn.dataset.category;
      mapPins.forEach((pin) => {
        if (category === 'all' || pin.dataset.type === category) {
          pin.classList.remove('hidden');
        } else {
          pin.classList.add('hidden');
        }
      });
    });
  });
});
