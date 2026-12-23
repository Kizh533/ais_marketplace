"use client";

/**
 * Страница аутентификации, регистрации и редактирования профиля (/profile).
 *
 * - Для гостя: вход по Email/паролю (POST /api/auth/login) со сворачиваемой подсказкой
 *   «Тестовые учетные записи из БД» (автоподстановка в форму) и регистрация
 *   нового Покупателя или Продавца (POST /api/auth/register).
 * - Для авторизованного пользователя: редактирование ФИО и телефона (PATCH /api/profile)
 *   с валидацией формата +7 (XXX) XXX-XX-XX и кнопка выхода (POST /api/auth/logout).
 */

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  User as UserIcon,
  Save,
  LogOut,
  LogIn,
  Shield,
  UserPlus,
  ChevronDown,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";
import { RoleCode, formatDateTime } from "@/lib/mock-data";
import {
  isValidEmail,
  isValidRuPhone,
  isValidPassword,
  formatRuPhoneInput,
} from "@/lib/validation";
import styles from "./page.module.css";

// Соответствие системных кодов ролей и стартовых маршрутов перенаправления после входа
const ROLE_HOME: Record<RoleCode, string> = {
  buyer: "/catalog",
  seller: "/seller",
  moderator: "/moderation",
  logistics_operator: "/logistics",
  pvz_worker: "/pvz",
};

/** Тестовые учетные записи, создаваемые скриптом prisma/seed.ts (пароль MarketPass2026!) */
const SEED_TEST_ACCOUNTS = [
  { role: "Покупатель", email: "buyer@market.ru" },
  { role: "Продавец", email: "seller@market.ru" },
  { role: "Менеджер по модерации", email: "moderator@market.ru" },
  { role: "Оператор логистики", email: "logistics@market.ru" },
  { role: "Работник ПВЗ (PVZ-SPB-01)", email: "pvz@market.ru" },
];

/**
 * Компонент страницы входа, регистрации и управления профилем (маршрут `/profile`).
 * Автоматически переключается между гостевыми вкладками (вход/регистрация)
 * и формой редактирования данных авторизованного пользователя.
 */
export default function ProfilePage() {
  // Хук программной навигации для перенаправления пользователя в его рабочий раздел
  const router = useRouter();
  // Получение состояния сессии и методов аутентификации/профиля из глобального контекста
  const {
    currentUser,
    authLoading,
    login,
    register,
    logout,
    updateProfile,
  } = useMarketplace();

  // Активная вкладка в гостевом режиме ("login" — вход, "register" — регистрация)
  const [authTab, setAuthTab] = useState<"login" | "register">("login");

  // Состояние полей и ошибок формы входа
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  // Общий индикатор выполнения сетевого запроса (вход, регистрация или сохранение профиля)
  const [submitting, setSubmitting] = useState(false);

  // Состояние полей, выбранной роли, согласия 152-ФЗ и ошибок формы регистрации
  const [regName, setRegName] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPhone, setRegPhone] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regRole, setRegRole] = useState<"buyer" | "seller">("buyer");
  const [regConsent, setRegConsent] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  // Состояние редактируемых полей ФИО и телефона для авторизованного пользователя
  const [fullName, setFullName] = useState(currentUser?.full_name ?? "");
  const [phone, setPhone] = useState(currentUser?.phone ?? "");

  // Эффект синхронизации локальных полей формы профиля при изменении текущей учетной записи
  useEffect(() => {
    setFullName(currentUser?.full_name ?? "");
    setPhone(currentUser?.phone ?? "");
  }, [currentUser]);

  // Клиентская валидация полей редактирования профиля
  const phoneValid = isValidRuPhone(phone);
  const profileValid = fullName.trim().length >= 2 && phoneValid;

  // Клиентская валидация полей формы регистрации и признак готовности к отправке
  const regEmailValid = regEmail === "" || isValidEmail(regEmail);
  const regPhoneValid = regPhone === "" || isValidRuPhone(regPhone);
  const regPassValid = regPassword === "" || isValidPassword(regPassword);
  const regFormReady =
    regName.trim().length >= 2 &&
    isValidEmail(regEmail) &&
    isValidRuPhone(regPhone) &&
    isValidPassword(regPassword) &&
    regConsent;

  /** Обработчик отправки формы входа по email и паролю с перенаправлением по роли */
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setSubmitting(true);
    const res = await login(loginEmail, loginPassword);
    setSubmitting(false);
    if (!res.ok || !res.user) {
      setLoginError(res.error ?? "Неверный email или пароль");
      return;
    }
    const home = ROLE_HOME[res.user.role_code as RoleCode] ?? "/";
    router.push(home);
  };

  /** Обработчик отправки формы регистрации нового покупателя или продавца */
  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!regFormReady) return;
    setRegError(null);
    setSubmitting(true);
    const res = await register({
      full_name: regName,
      email: regEmail,
      phone: regPhone,
      password: regPassword,
      role_code: regRole,
    });
    setSubmitting(false);
    if (!res.ok || !res.user) {
      setRegError(res.error ?? "Не удалось завершить регистрацию.");
      return;
    }
    router.push(ROLE_HOME[res.user.role_code as RoleCode] ?? "/catalog");
  };

  /** Обработчик сохранения обновленных ФИО и контактного телефона профиля */
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileValid) return;
    setSubmitting(true);
    await updateProfile(fullName, phone);
    setSubmitting(false);
  };

  /** Обработчик завершения текущей JWT-сессии и возврата на главную витрину */
  const handleLogout = async () => {
    await logout();
    router.push("/");
  };

  // Индикатор проверки активной серверной сессии при инициализации приложения
  if (authLoading) {
    return (
      <div className={styles.wrap}>
        <p style={{ color: "var(--text-muted)" }}>Проверка сессии...</p>
      </div>
    );
  }

  // Гостевой режим: вход по Email/паролю или регистрация новой учетной записи
  if (!currentUser) {
    return (
      <div className={styles.wrap}>
        {/* Заголовок гостевой формы аутентификации */}
        <div className={styles.header}>
          <h1 className={styles.title}>Вход и регистрация</h1>
          <p className={styles.subtitle}>
            Авторизация через серверную JWT-сессию (httpOnly cookie) и базу
            данных Microsoft SQL Server
          </p>
        </div>

        {/* Переключатель вкладок «Вход в аккаунт» и «Регистрация» */}
        <div className={styles.tabs} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={authTab === "login"}
            onClick={() => setAuthTab("login")}
            className={`${styles.tab} ${
              authTab === "login" ? styles.tabActive : ""
            }`}
          >
            <LogIn size={16} /> Вход в аккаунт
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={authTab === "register"}
            onClick={() => setAuthTab("register")}
            className={`${styles.tab} ${
              authTab === "register" ? styles.tabActive : ""
            }`}
          >
            <UserPlus size={16} /> Регистрация
          </button>
        </div>

        {authTab === "login" ? (
          /* Панель формы авторизации по email и паролю */
          <section className={styles.panel}>
            <form className={styles.form} onSubmit={handleLoginSubmit}>
              {loginError && (
                <div className={styles.errorBox}>{loginError}</div>
              )}

              <div className={styles.field}>
                <label htmlFor="login-email" className={styles.label}>
                  Электронная почта (email)
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  className={styles.input}
                  placeholder="buyer@market.ru"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="login-password" className={styles.label}>
                  Пароль
                </label>
                <input
                  id="login-password"
                  type="password"
                  required
                  className={styles.input}
                  placeholder="Введите пароль"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                />
              </div>

              <div>
                <button
                  type="submit"
                  className={styles.btnPrimary}
                  disabled={submitting}
                >
                  <LogIn size={16} /> {submitting ? "Вход..." : "Войти"}
                </button>
              </div>
            </form>

            {/* Сворачиваемая подсказка с тестовыми учетными записями из seed.ts */}
            <details className={styles.testAccounts}>
              <summary className={styles.testAccountsSummary}>
                <span>
                  Тестовые учетные записи из БД (нажмите для автоподстановки)
                </span>
                <ChevronDown size={16} />
              </summary>
              <div
                style={{
                  fontSize: 12.5,
                  color: "var(--text-muted)",
                  marginTop: 6,
                }}
              >
                Единый тестовый пароль: <code>MarketPass2026!</code>
              </div>
              <div className={styles.testAccountsGrid}>
                {SEED_TEST_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    className={styles.testAccountBtn}
                    onClick={() => {
                      setLoginEmail(acc.email);
                      setLoginPassword("MarketPass2026!");
                      setLoginError(null);
                    }}
                  >
                    <span className={styles.testRole}>{acc.role}</span>
                    <span className={styles.testEmail}>{acc.email}</span>
                  </button>
                ))}
              </div>
            </details>
          </section>
        ) : (
          /* Панель формы регистрации нового Покупателя или Продавца */
          <section className={styles.panel}>
            <form className={styles.form} onSubmit={handleRegisterSubmit}>
              {regError && <div className={styles.errorBox}>{regError}</div>}

              {/* Выбор роли регистрируемой учетной записи */}
              <div className={styles.field}>
                <span className={styles.label}>Тип учетной записи</span>
                <div className={styles.rolePicker}>
                  <label
                    className={`${styles.roleOption} ${
                      regRole === "buyer" ? styles.roleOptionSelected : ""
                    }`}
                  >
                    <input
                      type="radio"
                      name="reg_role"
                      checked={regRole === "buyer"}
                      onChange={() => setRegRole("buyer")}
                    />
                    Покупатель
                  </label>
                  <label
                    className={`${styles.roleOption} ${
                      regRole === "seller" ? styles.roleOptionSelected : ""
                    }`}
                  >
                    <input
                      type="radio"
                      name="reg_role"
                      checked={regRole === "seller"}
                      onChange={() => setRegRole("seller")}
                    />
                    Продавец
                  </label>
                </div>
              </div>

              {/* Поле ввода ФИО пользователя */}
              <div className={styles.field}>
                <label htmlFor="reg-name" className={styles.label}>
                  ФИО
                </label>
                <input
                  id="reg-name"
                  type="text"
                  required
                  className={styles.input}
                  placeholder="Иванов Иван Иванович"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                />
              </div>

              {/* Поле ввода email с мгновенной проверкой формата */}
              <div className={styles.field}>
                <label htmlFor="reg-email" className={styles.label}>
                  Электронная почта (email)
                </label>
                <input
                  id="reg-email"
                  type="email"
                  required
                  className={`${styles.input} ${
                    !regEmailValid ? styles.inputInvalid : ""
                  }`}
                  placeholder="name@domain.ru"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                />
                {!regEmailValid && (
                  <span className={styles.errorHint}>
                    Введите корректный email в формате name@domain.ru
                  </span>
                )}
              </div>

              {/* Поле ввода телефона с автоформатированием маски +7 (XXX) XXX-XX-XX */}
              <div className={styles.field}>
                <label htmlFor="reg-phone" className={styles.label}>
                  Телефон
                </label>
                <input
                  id="reg-phone"
                  type="tel"
                  required
                  className={`${styles.input} ${
                    !regPhoneValid ? styles.inputInvalid : ""
                  }`}
                  placeholder="+7 (999) 123-45-67"
                  value={regPhone}
                  onChange={(e) =>
                    setRegPhone(formatRuPhoneInput(e.target.value))
                  }
                />
                {!regPhoneValid && (
                  <span className={styles.errorHint}>
                    Введите телефон полностью в формате +7 (XXX) XXX-XX-XX
                  </span>
                )}
              </div>

              {/* Поле ввода пароля с проверкой минимальной длины */}
              <div className={styles.field}>
                <label htmlFor="reg-pass" className={styles.label}>
                  Пароль (минимум 8 символов)
                </label>
                <input
                  id="reg-pass"
                  type="password"
                  required
                  minLength={8}
                  className={`${styles.input} ${
                    !regPassValid ? styles.inputInvalid : ""
                  }`}
                  placeholder="Не менее 8 символов"
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                />
                {!regPassValid && (
                  <span className={styles.errorHint}>
                    Пароль должен содержать не менее 8 символов
                  </span>
                )}
              </div>

              {/* Обязательное согласие субъекта на обработку персональных данных (152-ФЗ) */}
              <label className={styles.checkboxRow}>
                <input
                  type="checkbox"
                  checked={regConsent}
                  onChange={(e) => setRegConsent(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>
                  Даю согласие на обработку персональных данных в соответствии с
                  152-ФЗ (BR-C2)
                </span>
              </label>

              <div>
                <button
                  type="submit"
                  className={styles.btnPrimary}
                  disabled={!regFormReady || submitting}
                >
                  <UserPlus size={16} />{" "}
                  {submitting ? "Регистрация..." : "Зарегистрироваться"}
                </button>
              </div>
            </form>
          </section>
        )}
      </div>
    );
  }

  // Авторизованный пользователь: экран просмотра и редактирования профиля, а также выхода из сессии
  return (
    <div className={styles.wrap}>
      {/* Заголовок страницы личного профиля */}
      <div className={styles.header}>
        <h1 className={styles.title}>Профиль пользователя</h1>
        <p className={styles.subtitle}>
          Управление личными данными учетной записи и сессией
        </p>
      </div>

      {/* Карточка профиля с ролью, датой согласия на обработку ПД и формой редактирования */}
      <section className={styles.panel}>
        {/* Шапка карточки: идентификатор пользователя, дата согласия 152-ФЗ и бейдж роли */}
        <div className={styles.panelHeader}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <UserIcon size={20} color="#2563eb" />
            <div>
              <strong style={{ fontSize: 16 }}>{currentUser.full_name}</strong>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                ID: {currentUser.user_id} • Согласие на обработку ПД (152-ФЗ):{" "}
                {formatDateTime(currentUser.pd_consent_at)}
                {currentUser.assigned_pvz_code &&
                  ` • ПВЗ: ${currentUser.assigned_pvz_code}`}
              </div>
            </div>
          </div>
          <span className={styles.roleBadge}>
            <Shield size={14} /> {currentUser.role_name}
          </span>
        </div>

        {/* Форма редактирования ФИО и телефона (логин email доступен только для чтения) */}
        <form className={styles.form} onSubmit={handleSaveProfile}>
          <div className={styles.field}>
            <label htmlFor="prof-email" className={styles.label}>
              Электронная почта (логин)
            </label>
            <input
              id="prof-email"
              type="email"
              readOnly
              className={`${styles.input} ${styles.inputReadonly}`}
              value={currentUser.email}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="prof-name" className={styles.label}>
              ФИО
            </label>
            <input
              id="prof-name"
              type="text"
              required
              className={`${styles.input} ${
                fullName.trim().length < 2 ? styles.inputInvalid : ""
              }`}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
            {fullName.trim().length < 2 && (
              <span className={styles.errorHint}>
                Укажите ФИО (не менее 2 символов)
              </span>
            )}
          </div>

          <div className={styles.field}>
            <label htmlFor="prof-phone" className={styles.label}>
              Телефон
            </label>
            <input
              id="prof-phone"
              type="tel"
              required
              className={`${styles.input} ${
                !phoneValid ? styles.inputInvalid : ""
              }`}
              placeholder="+7 (900) 000-00-00"
              value={phone}
              onChange={(e) => setPhone(formatRuPhoneInput(e.target.value))}
            />
            {!phoneValid && (
              <span className={styles.errorHint}>
                Введите номер в формате +7 (XXX) XXX-XX-XX
              </span>
            )}
          </div>

          {/* Панель действий: сохранение изменений профиля и выход из учетной записи */}
          <div className={styles.actionsRow}>
            <button
              type="submit"
              className={styles.btnPrimary}
              disabled={!profileValid || submitting}
            >
              <Save size={16} /> Сохранить изменения
            </button>

            <button
              type="button"
              className={styles.btnDanger}
              onClick={handleLogout}
            >
              <LogOut size={16} /> Выйти из аккаунта
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
