document.addEventListener('DOMContentLoaded', () => {
    const panels = {
        login: document.getElementById('loginPanel'),
        register: document.getElementById('registerPanel'),
        forgot: document.getElementById('forgotPanel')
    };

    const switcher = document.getElementById('authSwitcher');
    const switchBtns = document.querySelectorAll('.switcher-btn');

    function showPanel(mode) {
        Object.values(panels).forEach((p) => p.classList.remove('active'));
        if (panels[mode]) {
            panels[mode].classList.add('active');
        }

        if (mode === 'forgot') {
            switcher.style.display = 'none';
        } else {
            switcher.style.display = 'grid';
            switchBtns.forEach((btn) => {
                btn.classList.toggle('active', btn.dataset.target === mode);
            });
        }
    }

    const params = new URLSearchParams(window.location.search);
    const initialMode = params.get('mode');
    if (initialMode === 'register' || initialMode === 'forgot') {
        showPanel(initialMode);
    } else {
        showPanel('login');
    }

    switchBtns.forEach((btn) => {
        btn.addEventListener('click', () => showPanel(btn.dataset.target));
    });

    document.querySelectorAll('[data-go]').forEach((el) => {
        el.addEventListener('click', (e) => {
            e.preventDefault();
            showPanel(el.dataset.go);
        });
    });

    // Şifre görünürlüğü aç/kapat
    document.querySelectorAll('.toggle-password-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const input = document.getElementById(btn.dataset.target);
            if (!input) return;
            const isPassword = input.type === 'password';
            input.type = isPassword ? 'text' : 'password';
            btn.textContent = isPassword ? 'Gizle' : 'Göster';
        });
    });

    // Şifre gücü göstergesi
    const regPass = document.getElementById('regPassword');
    const strengthBar = document.getElementById('passwordStrengthBar');
    if (regPass && strengthBar) {
        regPass.addEventListener('input', () => {
            const val = regPass.value;
            let score = 0;
            if (val.length >= 6) score += 35;
            if (/[A-Z]/.test(val)) score += 25;
            if (/[0-9]/.test(val)) score += 20;
            if (/[^A-Za-z0-9]/.test(val)) score += 20;

            strengthBar.style.width = `${score}%`;
            if (score < 40) {
                strengthBar.style.backgroundColor = '#B65C56';
            } else if (score < 75) {
                strengthBar.style.backgroundColor = '#B39A76';
            } else {
                strengthBar.style.backgroundColor = '#496653';
            }
        });
    }

    // Giriş formu
    const loginForm = document.getElementById('loginForm');
    const loginFeedback = document.getElementById('loginFeedback');
    if (loginForm) {
        loginForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const email = document.getElementById('loginEmail').value.trim();
            const pass = document.getElementById('loginPassword').value.trim();

            if (!email || !pass) {
                loginFeedback.className = 'feedback-box error';
                loginFeedback.textContent = 'Lütfen e-posta adresini ve şifreni gir.';
                return;
            }

            loginFeedback.className = 'feedback-box success';
            loginFeedback.textContent = 'Giriş doğrulandı, panele yönlendiriliyorsun...';
            setTimeout(() => {
                window.location.href = 'dashboard.html';
            }, 600);
        });
    }

    // Kayıt formu
    const registerForm = document.getElementById('registerForm');
    const registerFeedback = document.getElementById('registerFeedback');
    if (registerForm) {
        registerForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const p1 = document.getElementById('regPassword').value;
            const p2 = document.getElementById('regPasswordConfirm').value;
            const terms = document.getElementById('acceptTerms').checked;

            if (p1.length < 6) {
                registerFeedback.className = 'feedback-box error';
                registerFeedback.textContent = 'Şifre en az 6 karakter olmalıdır.';
                return;
            }
            if (p1 !== p2) {
                registerFeedback.className = 'feedback-box error';
                registerFeedback.textContent = 'Şifre tekrarı eşleşmiyor.';
                return;
            }
            if (!terms) {
                registerFeedback.className = 'feedback-box error';
                registerFeedback.textContent = 'Devam etmek için kullanım koşullarını kabul etmelisin.';
                return;
            }

            registerFeedback.className = 'feedback-box success';
            registerFeedback.textContent = 'Hesabın oluşturuldu! Panele yönlendiriliyorsun...';
            setTimeout(() => {
                window.location.href = 'dashboard.html';
            }, 700);
        });
    }

    // Şifremi unuttum formu
    const forgotForm = document.getElementById('forgotForm');
    const forgotFormWrap = document.getElementById('forgotFormWrap');
    const resetSuccessBox = document.getElementById('resetSuccessBox');
    const returnToLoginFromSuccess = document.getElementById('returnToLoginFromSuccess');

    if (forgotForm) {
        forgotForm.addEventListener('submit', (e) => {
            e.preventDefault();
            const email = document.getElementById('forgotEmail').value.trim();
            const fb = document.getElementById('forgotFeedback');
            if (!email) {
                fb.className = 'feedback-box error';
                fb.textContent = 'Lütfen geçerli bir e-posta adresi gir.';
                return;
            }
            forgotFormWrap.style.display = 'none';
            resetSuccessBox.classList.add('active');
        });
    }

    if (returnToLoginFromSuccess) {
        returnToLoginFromSuccess.addEventListener('click', () => {
            resetSuccessBox.classList.remove('active');
            forgotFormWrap.style.display = 'block';
            showPanel('login');
        });
    }
});