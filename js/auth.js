document.addEventListener('DOMContentLoaded', () => {
    const panels = {
        login: document.getElementById('loginPanel'),
        register: document.getElementById('registerPanel'),
        forgot: document.getElementById('forgotPanel'),
        reset: document.getElementById('resetPanel')
    };
    const switcher = document.getElementById('authSwitcher');
    const switchBtns = document.querySelectorAll('.switcher-btn');

    function showPanel(mode) {
        Object.values(panels).forEach((panel) => panel.classList.remove('active'));
        if (panels[mode]) panels[mode].classList.add('active');
        const hideSwitcher = mode === 'forgot' || mode === 'reset';
        switcher.style.display = hideSwitcher ? 'none' : 'grid';
        switchBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.target === mode));
    }

    function showFeedback(element, message, type) {
        element.className = `feedback-box ${type}`;
        element.textContent = message;
    }

    async function postJson(url, body) {
        const response = await window.shewayApiFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            const isMissingApi = response.status === 404 && !result.error;
            const error = new Error(result.error || (isMissingApi
                ? 'Şifre yenileme servisi bulunamadı. Yerel kullanım için uygulamayı Node.js sunucusundan aç.'
                : `İstek tamamlanamadı (HTTP ${response.status}).`));
            error.status = response.status;
            throw error;
        }
        return result;
    }

    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const initialMode = params.get('mode');
    showPanel(['register', 'forgot', 'reset'].includes(initialMode) ? initialMode : 'login');
    if (initialMode === 'reset') {
        document.getElementById('resetToken').value = hashParams.get('token') || params.get('token') || '';
        if (!document.getElementById('resetToken').value) {
            showFeedback(document.getElementById('resetFeedback'), 'Şifre yenileme bağlantısı eksik.', 'error');
        }
    }
    if (params.get('verified') === '1') {
        showFeedback(document.getElementById('loginFeedback'), 'E-posta adresin doğrulandı. Giriş yapabilirsin.', 'success');
    } else if (params.get('verified') === '0') {
        showFeedback(document.getElementById('loginFeedback'), 'Doğrulama bağlantısı geçersiz veya süresi dolmuş. Yeni bağlantı iste.', 'error');
        document.getElementById('loginResendVerification').hidden = false;
    }

    if (initialMode === 'verify') {
        const token = hashParams.get('token');
        window.history.replaceState(null, '', `${window.location.pathname}?mode=login`);
        if (!token) {
            showFeedback(document.getElementById('loginFeedback'), 'Doğrulama bağlantısı eksik.', 'error');
        } else {
            postJson('/api/auth/verify-email', { token })
                .then((result) => showFeedback(document.getElementById('loginFeedback'), result.message, 'success'))
                .catch((error) => showFeedback(document.getElementById('loginFeedback'), error.message, 'error'));
        }
    }

    switchBtns.forEach((btn) => btn.addEventListener('click', () => showPanel(btn.dataset.target)));
    document.querySelectorAll('[data-go]').forEach((el) => {
        el.addEventListener('click', (event) => {
            event.preventDefault();
            showPanel(el.dataset.go);
        });
    });

    document.querySelectorAll('.toggle-password-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const input = document.getElementById(btn.dataset.target);
            if (!input) return;
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            btn.textContent = show ? 'Gizle' : 'Göster';
        });
    });

    const regPass = document.getElementById('regPassword');
    const strengthBar = document.getElementById('passwordStrengthBar');
    if (regPass && strengthBar) {
        regPass.addEventListener('input', () => {
            const value = regPass.value;
            let score = 0;
            if (value.length >= 8) score += 35;
            if (/[A-Z]/.test(value)) score += 25;
            if (/[0-9]/.test(value)) score += 20;
            if (/[^A-Za-z0-9]/.test(value)) score += 20;
            strengthBar.style.width = `${score}%`;
            strengthBar.style.backgroundColor = score < 40 ? '#B65C56' : score < 75 ? '#B39A76' : '#496653';
        });
    }

    async function resendVerification(email, feedback, button) {
        if (!email) {
            showFeedback(feedback, 'Önce e-posta adresini gir.', 'error');
            return;
        }
        button.disabled = true;
        try {
            const result = await postJson('/api/auth/resend-verification', { email });
            showFeedback(feedback, result.message, 'success');
        } catch (error) {
            showFeedback(feedback, error.message, 'error');
        } finally {
            button.disabled = false;
        }
    }

    const loginForm = document.getElementById('loginForm');
    const loginFeedback = document.getElementById('loginFeedback');
    const loginResend = document.getElementById('loginResendVerification');
    loginForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        loginResend.hidden = true;
        const email = document.getElementById('loginEmail').value.trim();
        const password = document.getElementById('loginPassword').value;
        if (!email || !password) {
            showFeedback(loginFeedback, 'Lütfen e-posta adresini ve şifreni gir.', 'error');
            return;
        }
        const submitButton = loginForm.querySelector('[type="submit"]');
        submitButton.disabled = true;
        try {
            const rememberMe = Boolean(document.getElementById('rememberMe')?.checked);
            await postJson('/api/auth/login', { email, password, rememberMe });
            showFeedback(loginFeedback, 'Giriş başarılı. Panele yönlendiriliyorsun…', 'success');
            window.setTimeout(() => window.location.replace('dashboard.html'), 500);
        } catch (error) {
            showFeedback(loginFeedback, error.message, 'error');
            if (error.status === 403) loginResend.hidden = false;
        } finally {
            submitButton.disabled = false;
        }
    });
    loginResend.addEventListener('click', () => resendVerification(
        document.getElementById('loginEmail').value.trim(), loginFeedback, loginResend
    ));

    const registerForm = document.getElementById('registerForm');
    const registerFeedback = document.getElementById('registerFeedback');
    const registerResend = document.getElementById('registerResendVerification');
    registerForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submitButton = registerForm.querySelector('[type="submit"]');
        const payload = {
            fullName: document.getElementById('regName').value.trim(),
            username: document.getElementById('regUsername').value.trim(),
            email: document.getElementById('regEmail').value.trim(),
            phone: document.getElementById('regPhone').value.trim(),
            password: document.getElementById('regPassword').value,
            passwordConfirm: document.getElementById('regPasswordConfirm').value,
            termsAccepted: document.getElementById('acceptTerms').checked
        };

        if (payload.password.length < 8) {
            showFeedback(registerFeedback, 'Şifre en az 8 karakter olmalıdır.', 'error');
            return;
        }
        if (payload.password !== payload.passwordConfirm) {
            showFeedback(registerFeedback, 'Şifre tekrarı eşleşmiyor.', 'error');
            return;
        }
        if (!payload.termsAccepted) {
            showFeedback(registerFeedback, 'Devam etmek için kullanım koşullarını kabul etmelisin.', 'error');
            return;
        }

        submitButton.disabled = true;
        registerResend.hidden = true;
        try {
            const result = await postJson('/api/auth/register', payload);
            let message = result.message;
            if (result.emailDelivery === 'console') {
                message += ' Geliştirme modunda bağlantı sunucu terminaline yazıldı.';
            }
            showFeedback(registerFeedback, message, result.emailSent ? 'success' : 'error');
            registerResend.hidden = false;
        } catch (error) {
            showFeedback(registerFeedback, error.message, 'error');
        } finally {
            submitButton.disabled = false;
        }
    });
    registerResend.addEventListener('click', () => resendVerification(
        document.getElementById('regEmail').value.trim(), registerFeedback, registerResend
    ));

    const forgotForm = document.getElementById('forgotForm');
    const forgotFeedback = document.getElementById('forgotFeedback');
    forgotForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const email = document.getElementById('forgotEmail').value.trim();
        try {
            const result = await postJson('/api/auth/password/forgot', { email });
            showFeedback(forgotFeedback, result.message, 'success');
        } catch (error) {
            showFeedback(forgotFeedback, error.message, 'error');
        }
    });

    const resetForm = document.getElementById('resetForm');
    resetForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const feedback = document.getElementById('resetFeedback');
        const submitButton = resetForm.querySelector('[type="submit"]');
        const password = document.getElementById('resetPassword').value;
        const passwordConfirm = document.getElementById('resetPasswordConfirm').value;
        if (password.length < 8 || password !== passwordConfirm) {
            showFeedback(feedback, password.length < 8 ? 'Şifre en az 8 karakter olmalıdır.' : 'Şifre tekrarı eşleşmiyor.', 'error');
            return;
        }
        submitButton.disabled = true;
        try {
            const result = await postJson('/api/auth/password/reset', {
                token: document.getElementById('resetToken').value,
                password,
                passwordConfirm
            });
            showFeedback(feedback, result.message, 'success');
            window.history.replaceState(null, '', `${window.location.pathname}?mode=login`);
            window.setTimeout(() => {
                showPanel('login');
                showFeedback(loginFeedback, 'Şifren yenilendi. Yeni şifrenle giriş yap.', 'success');
            }, 900);
        } catch (error) {
            showFeedback(feedback, error.message, 'error');
        } finally {
            submitButton.disabled = false;
        }
    });

    async function googleSignIn(credential) {
        const registerMode = panels.register.classList.contains('active');
        const feedback = registerMode ? registerFeedback : loginFeedback;
        try {
            await postJson('/api/auth/google', {
                credential,
                termsAccepted: document.getElementById('acceptTerms').checked
            });
            showFeedback(feedback, 'Google ile giriş başarılı. Panele yönlendiriliyorsun…', 'success');
            window.setTimeout(() => window.location.replace('dashboard.html'), 500);
        } catch (error) {
            showFeedback(feedback, error.message, 'error');
        }
    }

    async function initializeGoogleSignIn() {
        try {
            const response = await window.shewayApiFetch('/api/config');
            const config = await response.json();
            if (!config.googleClientId) return;

            const script = document.createElement('script');
            script.src = 'https://accounts.google.com/gsi/client';
            script.async = true;
            script.defer = true;
            script.onload = () => {
                window.google.accounts.id.initialize({
                    client_id: config.googleClientId,
                    callback: ({ credential }) => googleSignIn(credential)
                });
                window.google.accounts.id.renderButton(document.getElementById('googleLoginButton'), {
                    theme: 'outline', size: 'large', text: 'signin_with', width: 320
                });
                window.google.accounts.id.renderButton(document.getElementById('googleRegisterButton'), {
                    theme: 'outline', size: 'large', text: 'signup_with', width: 320
                });
                document.querySelectorAll('.google-fallback').forEach((button) => { button.hidden = true; });
            };
            document.head.appendChild(script);
        } catch {
            // Google yapılandırması yoksa alternatif buton açıklaması görünür kalır.
        }
    }

    initializeGoogleSignIn();
});
