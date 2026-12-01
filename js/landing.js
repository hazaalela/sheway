document.addEventListener('DOMContentLoaded', () => {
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