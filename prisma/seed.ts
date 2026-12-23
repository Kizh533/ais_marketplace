/**
 * Идемпотентный скрипт начального заполнения (seed) базы данных MarketplaceDB.
 *
 * Создает 5 ролей, 5 тестовых пользователей (пароль MarketPass2026!, bcrypt cost=12),
 * 3 пункта выдачи (ПВЗ), складские ячейки, дерево категорий, 6 товаров с реальными
 * изображениями + 1 товар на модерации, складские остатки, 3 демонстрационных заказа
 * на разных этапах жизненного цикла, 1 заявку на онбординг и 1 заявку на возврат.
 *
 * Повторный запуск (npx prisma db seed) безопасен и не создает дубликатов даже при
 * наличии установленных триггеров AFTER UPDATE в MS SQL Server.
 */

import "dotenv/config";
import bcrypt from "bcrypt";
import { PrismaClient } from "@prisma/client";

// Инициализация клиента Prisma для подключения к MS SQL Server
const prisma = new PrismaClient();

// Единый демонстрационный пароль для всех тестовых учетных записей и фактор стоимости bcrypt
const DEMO_PASSWORD = "MarketPass2026!";
const BCRYPT_ROUNDS = 12;

/** Основная идемпотентная процедура начального заполнения БД MarketplaceDB */
async function main() {
  console.log("Запуск идемпотентного заполнения БД MarketplaceDB...");

  // Хешируем единый тестовый пароль один раз (cost = 12)
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, BCRYPT_ROUNDS);

  // --------------------------------------------------------------------------
  // 1. Роли системы (5 рабочих ролей)
  // --------------------------------------------------------------------------
  const rolesData = [
    { role_code: "buyer", role_name: "Покупатель" },
    { role_code: "seller", role_name: "Продавец" },
    { role_code: "moderator", role_name: "Менеджер по модерации" },
    { role_code: "logistics_operator", role_name: "Оператор логистики" },
    { role_code: "pvz_worker", role_name: "Работник ПВЗ" },
  ] as const;

  // Создаем или обновляем справочник ролей и сохраняем соответствие role_code -> role_id
  const roleMap: Record<string, number> = {};
  for (const r of rolesData) {
    // Идемпотентная запись роли в таблицу roles
    const role = await prisma.role.upsert({
      where: { role_code: r.role_code },
      update: { role_name: r.role_name },
      create: { role_code: r.role_code, role_name: r.role_name },
    });
    roleMap[r.role_code] = role.role_id;
  }

  // --------------------------------------------------------------------------
  // 2. Пункты выдачи заказов (ПВЗ, BR-F4)
  // --------------------------------------------------------------------------
  const pvzData = [
    {
      pvz_code: "PVZ-SPB-01",
      city: "Санкт-Петербург",
      address: "ул. Большая Морская, д. 67 (у ГУАП)",
      work_hours: "Ежедневно 09:00–21:00",
      storage_days: 7,
    },
    {
      pvz_code: "PVZ-SPB-02",
      city: "Санкт-Петербург",
      address: "ул. Гастелло, д. 15",
      work_hours: "Ежедневно 10:00–22:00",
      storage_days: 7,
    },
    {
      pvz_code: "PVZ-SPB-03",
      city: "Санкт-Петербург",
      address: "Невский проспект, д. 114",
      work_hours: "Пн–Сб 09:00–21:00",
      storage_days: 5,
    },
  ];

  // Сохраняем карту кодов ПВЗ для последующей привязки работника и заказов
  const pvzMap: Record<string, number> = {};
  for (const p of pvzData) {
    // Идемпотентное создание или обновление пункта выдачи заказов
    const pvz = await prisma.pickupPoint.upsert({
      where: { pvz_code: p.pvz_code },
      update: {
        city: p.city,
        address: p.address,
        work_hours: p.work_hours,
        storage_days: p.storage_days,
        is_active: true,
      },
      create: { ...p, is_active: true },
    });
    pvzMap[p.pvz_code] = pvz.pvz_id;
  }

  // --------------------------------------------------------------------------
  // 3. Тестовые пользователи (по одному для каждой роли)
  // --------------------------------------------------------------------------
  const usersData = [
    {
      email: "buyer@market.ru",
      phone: "+7 (921) 555-12-34",
      full_name: "Иванов Алексей Петрович",
      role_code: "buyer",
      assigned_pvz_id: null,
    },
    {
      email: "seller@market.ru",
      phone: "+7 (812) 400-88-99",
      full_name: "Смирнов Дмитрий Викторович",
      role_code: "seller",
      assigned_pvz_id: null,
    },
    {
      email: "moderator@market.ru",
      phone: "+7 (812) 700-01-01",
      full_name: "Орлова Марина Андреевна",
      role_code: "moderator",
      assigned_pvz_id: null,
    },
    {
      email: "logistics@market.ru",
      phone: "+7 (812) 700-02-02",
      full_name: "Соколов Игорь Николаевич",
      role_code: "logistics_operator",
      assigned_pvz_id: null,
    },
    {
      email: "pvz@market.ru",
      phone: "+7 (812) 700-03-05",
      full_name: "Петрова Анна Дмитриевна",
      role_code: "pvz_worker",
      assigned_pvz_id: pvzMap["PVZ-SPB-01"], // Привязка работника к ПВЗ PVZ-SPB-01
    },
  ];

  // Карта соответствия email -> user_id для связывания последующих сущностей
  const userMap: Record<string, bigint> = {};
  for (const u of usersData) {
    // Идемпотентная вставка или обновление тестового пользователя с bcrypt-хешем пароля
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: {
        role_id: roleMap[u.role_code],
        full_name: u.full_name,
        phone: u.phone,
        assigned_pvz_id: u.assigned_pvz_id,
        is_active: true,
      },
      create: {
        role_id: roleMap[u.role_code],
        email: u.email,
        phone: u.phone,
        full_name: u.full_name,
        password_hash: passwordHash,
        assigned_pvz_id: u.assigned_pvz_id,
        is_active: true,
      },
    });
    userMap[u.email] = user.user_id;
  }

  // --------------------------------------------------------------------------
  // 4. Профили юрлиц/ИП продавца (3 одобренных профиля: ООО, ИП и самозанятый)
  // --------------------------------------------------------------------------
  // Профиль №1: ООО «ТехноМир СПб» (обычная модерация, высокий рейтинг)
  const sellerProfile1 = await prisma.sellerProfile.upsert({
    where: { inn: "7810456123" },
    update: {
      user_id: userMap["seller@market.ru"],
      legal_name: "ООО «ТехноМир СПб»",
      verification_status: "verified",
      rating: 4.8,
    },
    create: {
      user_id: userMap["seller@market.ru"],
      tax_status: "llc",
      inn: "7810456123",
      legal_name: "ООО «ТехноМир СПб»",
      payout_requisites:
        "р/с 40702810400000123456 в ПАО Сбербанк, БИК 044030653",
      verification_status: "verified",
      is_risky: false,
      rating: 4.8,
    },
  });

  // Профиль №2: ИП Смирнов Д. В. с флагом усиленной модерации (is_risky = true, BR-A7)
  const sellerProfile2 = await prisma.sellerProfile.upsert({
    where: { inn: "780512345678" },
    update: {
      user_id: userMap["seller@market.ru"],
      legal_name: "ИП Смирнов Д. В. (Nordic Home)",
      verification_status: "verified",
      is_risky: true,
      rating: 4.3,
    },
    create: {
      user_id: userMap["seller@market.ru"],
      tax_status: "ie",
      inn: "780512345678",
      legal_name: "ИП Смирнов Д. В. (Nordic Home)",
      payout_requisites:
        "р/с 40802810900000654321 в АО «ТБанк», БИК 044525974",
      verification_status: "verified",
      is_risky: true, // BR-A7: усиленная модерация
      rating: 4.3,
    },
  });

  // Профиль №3: самозанятый продавец аксессуаров
  const sellerProfile3 = await prisma.sellerProfile.upsert({
    where: { inn: "780199887766" },
    update: {
      user_id: userMap["seller@market.ru"],
      legal_name: "Самозанятый Смирнов Д. В. (Аксессуары)",
      verification_status: "verified",
      rating: 4.9,
    },
    create: {
      user_id: userMap["seller@market.ru"],
      tax_status: "self_employed",
      inn: "780199887766",
      legal_name: "Самозанятый Смирнов Д. В. (Аксессуары)",
      payout_requisites:
        "р/с 40817810200000112233 в ПАО Сбербанк, БИК 044030653",
      verification_status: "verified",
      is_risky: false,
      rating: 4.9,
    },
  });

  // --------------------------------------------------------------------------
  // 5. Ячейки адресного хранения на складе (всего 60 ячеек, зоны A, B, C, D, BR-F3):
  //    - 18 ячеек распределены по 6 шт. за 3 одобренными юрлицами продавца;
  //    - 42 ячейки свободны (seller_id = null) для автоматического выделения
  //      триггером trg_onboarding_sync_seller_profile при новых заявках онбординга.
  // --------------------------------------------------------------------------
  const cellsData: {
    key: string;
    zone: string;
    rack: string;
    shelf: string;
    bin: string;
    seller_id: bigint | null;
  }[] = [
    // 6 ячеек юрлица №1 (ООО «ТехноМир СПб»)
    { key: "A-01-02-04", zone: "A", rack: "01", shelf: "02", bin: "04", seller_id: sellerProfile1.seller_id },
    { key: "A-02-01-08", zone: "A", rack: "02", shelf: "01", bin: "08", seller_id: sellerProfile1.seller_id },
    { key: "B-04-03-02", zone: "B", rack: "04", shelf: "03", bin: "02", seller_id: sellerProfile1.seller_id },
    { key: "C-03-04-06", zone: "C", rack: "03", shelf: "04", bin: "06", seller_id: sellerProfile1.seller_id },
    { key: "A-01-01-01", zone: "A", rack: "01", shelf: "01", bin: "01", seller_id: sellerProfile1.seller_id },
    { key: "A-01-01-02", zone: "A", rack: "01", shelf: "01", bin: "02", seller_id: sellerProfile1.seller_id },

    // 6 ячеек юрлица №2 (ИП Смирнов Д. В.)
    { key: "B-05-02-11", zone: "B", rack: "05", shelf: "02", bin: "11", seller_id: sellerProfile2.seller_id },
    { key: "C-01-01-01", zone: "C", rack: "01", shelf: "01", bin: "01", seller_id: sellerProfile2.seller_id },
    { key: "B-05-01-01", zone: "B", rack: "05", shelf: "01", bin: "01", seller_id: sellerProfile2.seller_id },
    { key: "B-05-01-02", zone: "B", rack: "05", shelf: "01", bin: "02", seller_id: sellerProfile2.seller_id },
    { key: "C-01-02-01", zone: "C", rack: "01", shelf: "02", bin: "01", seller_id: sellerProfile2.seller_id },
    { key: "C-01-02-02", zone: "C", rack: "01", shelf: "02", bin: "02", seller_id: sellerProfile2.seller_id },

    // 6 ячеек юрлица №3 (Самозанятый Смирнов Д. В.)
    { key: "C-02-01-01", zone: "C", rack: "02", shelf: "01", bin: "01", seller_id: sellerProfile3.seller_id },
    { key: "C-02-01-02", zone: "C", rack: "02", shelf: "01", bin: "02", seller_id: sellerProfile3.seller_id },
    { key: "C-02-01-03", zone: "C", rack: "02", shelf: "01", bin: "03", seller_id: sellerProfile3.seller_id },
    { key: "C-02-02-01", zone: "C", rack: "02", shelf: "02", bin: "01", seller_id: sellerProfile3.seller_id },
    { key: "C-02-02-02", zone: "C", rack: "02", shelf: "02", bin: "02", seller_id: sellerProfile3.seller_id },
    { key: "C-02-02-03", zone: "C", rack: "02", shelf: "02", bin: "03", seller_id: sellerProfile3.seller_id },
  ];

  // Добавляем 42 свободные ячейки в зонах A, B, C, D (итого 18 + 42 = 60 ячеек)
  const freeCellCoords: [string, string, string, string][] = [
    // Зона A (11 свободных -> всего 15 в зоне A)
    ["A", "01", "01", "03"], ["A", "01", "01", "04"], ["A", "01", "02", "01"],
    ["A", "01", "02", "02"], ["A", "01", "02", "03"], ["A", "02", "01", "01"],
    ["A", "02", "01", "02"], ["A", "02", "01", "03"], ["A", "02", "02", "01"],
    ["A", "02", "02", "02"], ["A", "02", "02", "03"],
    // Зона B (11 свободных -> всего 15 в зоне B)
    ["B", "04", "01", "01"], ["B", "04", "01", "02"], ["B", "04", "01", "03"],
    ["B", "04", "02", "01"], ["B", "04", "02", "02"], ["B", "04", "02", "03"],
    ["B", "04", "03", "01"], ["B", "04", "03", "03"], ["B", "05", "01", "03"],
    ["B", "05", "02", "01"], ["B", "05", "02", "02"],
    // Зона C (5 свободных -> всего 15 в зоне C)
    ["C", "01", "01", "02"], ["C", "01", "01", "03"], ["C", "03", "01", "01"],
    ["C", "03", "01", "02"], ["C", "03", "01", "03"],
    // Зона D (15 свободных -> всего 15 в зоне D)
    ["D", "01", "01", "01"], ["D", "01", "01", "02"], ["D", "01", "01", "03"],
    ["D", "01", "02", "01"], ["D", "01", "02", "02"], ["D", "01", "02", "03"],
    ["D", "02", "01", "01"], ["D", "02", "01", "02"], ["D", "02", "01", "03"],
    ["D", "02", "02", "01"], ["D", "02", "02", "02"], ["D", "02", "02", "03"],
    ["D", "03", "01", "01"], ["D", "03", "01", "02"], ["D", "03", "01", "03"],
  ];

  for (const [zone, rack, shelf, bin] of freeCellCoords) {
    cellsData.push({
      key: `${zone}-${rack}-${shelf}-${bin}`,
      zone,
      rack,
      shelf,
      bin,
      seller_id: null,
    });
  }

  // Формируем карту адресов ячеек и записываем все 60 ячеек в таблицу storage_cells
  const cellMap: Record<string, number> = {};
  for (const c of cellsData) {
    // Идемпотентная вставка или обновление ячейки по составному адресу зона-стеллаж-полка-ячейка
    const cell = await prisma.storageCell.upsert({
      where: {
        zone_rack_shelf_bin: {
          zone: c.zone,
          rack: c.rack,
          shelf: c.shelf,
          bin: c.bin,
        },
      },
      update: {
        is_active: true,
        ...(c.seller_id !== null ? { seller_id: c.seller_id } : {}),
      },
      create: {
        zone: c.zone,
        rack: c.rack,
        shelf: c.shelf,
        bin: c.bin,
        seller_id: c.seller_id,
        is_active: true,
      },
    });
    cellMap[c.key] = cell.cell_id;
  }

  // --------------------------------------------------------------------------
  // 5.1. Очистка тестового профиля без ячеек и гарантия наличия ячеек у всех
  //      верифицированных юрлиц продавца
  // --------------------------------------------------------------------------
  // Если во время ручного тестирования был создан профиль «ИП Васильев Алексей Игоревич»
  // (ИНН 780412345678) без товаров и складских ячеек, аккуратно удаляем его и заявку.
  // Ищем возможный тестовый профиль без ячеек и товаров, оставшийся после ручных проверок
  const leftoverTestSeller = await prisma.sellerProfile.findFirst({
    where: {
      OR: [
        { inn: "780412345678" },
        { legal_name: "ИП Васильев Алексей Игоревич" },
      ],
    },
    include: {
      _count: { select: { products: true, storage_cells: true } },
    },
  });
  if (
    leftoverTestSeller &&
    leftoverTestSeller._count.products === 0 &&
    leftoverTestSeller._count.storage_cells === 0
  ) {
    // Удаляем пустой тестовый профиль продавца
    await prisma.sellerProfile.delete({
      where: { seller_id: leftoverTestSeller.seller_id },
    });
    // Удаляем соответствующие заявки онбординга
    await prisma.onboardingApplication.deleteMany({
      where: {
        OR: [
          { inn: leftoverTestSeller.inn },
          { legal_name: "ИП Васильев Алексей Игоревич" },
        ],
      },
    });
    console.log(
      "Удалена тестовая запись профиля «ИП Васильев Алексей Игоревич» без закрепленных ячеек."
    );
  }

  // Проверяем все оставшиеся верифицированные профили продавца:
  // если у какого-либо профиля 0 ячеек, автоматически выделяем до 6 свободных ячеек.
  const allVerifiedProfiles = await prisma.sellerProfile.findMany({
    where: { verification_status: "verified" },
    include: { _count: { select: { storage_cells: true } } },
  });
  for (const prof of allVerifiedProfiles) {
    if (prof._count.storage_cells === 0) {
      // Подбираем до 6 первых свободных активных ячеек
      const freeCells = await prisma.storageCell.findMany({
        where: { seller_id: null, is_active: true },
        orderBy: { cell_id: "asc" },
        take: 6,
      });
      if (freeCells.length > 0) {
        // Закрепляем выбранные свободные ячейки за верифицированным юрлицом
        await prisma.storageCell.updateMany({
          where: { cell_id: { in: freeCells.map((fc) => fc.cell_id) } },
          data: { seller_id: prof.seller_id },
        });
        console.log(
          `Профилю «${prof.legal_name}» автоматически выделено ячеек: ${freeCells.length}.`
        );
      }
    }
  }

  // --------------------------------------------------------------------------
  // 6. Дерево категорий (родительские и листовые категории, BR-F2)
  // --------------------------------------------------------------------------
  /** Идемпотентно возвращает существующую или создает новую категорию каталога */
  async function ensureCategory(
    name: string,
    parentId: number | null,
    isLeaf: boolean,
    commissionRate: number
  ): Promise<number> {
    // Проверяем наличие категории с тем же именем и родителем
    const existing = await prisma.category.findFirst({
      where: { category_name: name, parent_id: parentId },
    });
    if (existing) return existing.category_id;
    // Создаем новую запись категории с заданной ставкой комиссии площадки
    const created = await prisma.category.create({
      data: {
        category_name: name,
        parent_id: parentId,
        is_leaf: isLeaf,
        commission_rate: commissionRate,
      },
    });
    return created.category_id;
  }

  const catElectronics = await ensureCategory("Электроника", null, false, 8.0);
  const catAudio = await ensureCategory("Наушники и аудио", catElectronics, true, 8.5);
  const catLaptops = await ensureCategory("Ноутбуки и периферия", catElectronics, true, 7.0);

  const catHome = await ensureCategory("Дом и кухня", null, false, 12.0);
  const catSmartHome = await ensureCategory("Умная техника для дома", catHome, true, 10.5);
  const catCoffee = await ensureCategory("Кофеварки и посуда", catHome, true, 12.0);

  const catSport = await ensureCategory("Спорт и активный отдых", null, false, 11.0);
  const catFitness = await ensureCategory("Фитнес-гаджеты", catSport, true, 9.5);

  // Базовая листовая категория «Другое» с комиссией 10%
  await ensureCategory("Другое", null, true, 10.0);

  // --------------------------------------------------------------------------
  // 7. Карточки товаров (6 опубликованных с реальными фото + 1 на модерации)
  //    Используем проверку findFirst + create/updateMany для совместимости
  //    с AFTER UPDATE триггерами MS SQL Server (без конфликта OUTPUT clause).
  // --------------------------------------------------------------------------
  const productsSeed = [
    {
      sku_code: "TM-AUD-001",
      seller_id: sellerProfile1.seller_id,
      category_id: catAudio,
      title: "Беспроводные наушники SoundPulse Pro ANC",
      description:
        "Полноразмерные Bluetooth 5.3 наушники с активным шумоподавлением до 42 дБ, автономностью до 50 часов и быстрой зарядкой USB-C.",
      attributes_json: JSON.stringify({
        Цвет: "Графит",
        Шумоподавление: "ANC",
        Автономность: "50 ч",
      }),
      image_url: "/images/products/headphones.webp",
      price: 8990,
      moderation_status: "published",
      moderation_comment: null as string | null,
      rating: 4.9,
      cellKey: "A-01-02-04",
      quantity: 24,
      reserved: 1,
    },
    {
      sku_code: "TM-KEY-014",
      seller_id: sellerProfile1.seller_id,
      category_id: catLaptops,
      title: "Механическая клавиатура KeyForge 75% Hot-Swap",
      description:
        "Компактная механическая клавиатура формата 75% на тихих линейных переключателях, PBT-кейкапы, три режима подключения.",
      attributes_json: JSON.stringify({
        Переключатели: "Linear Red",
        Формат: "75%",
        Подсветка: "RGB",
      }),
      image_url: "/images/products/keyboard.webp",
      price: 6490,
      moderation_status: "published",
      moderation_comment: null,
      rating: 4.8,
      cellKey: "A-02-01-08",
      quantity: 15,
      reserved: 1,
    },
    {
      sku_code: "TM-MON-027",
      seller_id: sellerProfile1.seller_id,
      category_id: catLaptops,
      title: 'Монитор 27" VisionPro IPS 2K 165Hz',
      description:
        "Игровой и рабочий IPS-монитор с разрешением 2560×1440, охватом 99% sRGB и эргономичной подставкой с регулировкой высоты.",
      attributes_json: JSON.stringify({
        Диагональ: '27"',
        Разрешение: "2560×1440",
        Матрица: "IPS 165 Гц",
      }),
      image_url: "/images/products/monitor.jpg",
      price: 24990,
      moderation_status: "published",
      moderation_comment: null,
      rating: 4.7,
      cellKey: "B-04-03-02",
      quantity: 7,
      reserved: 0,
    },
    {
      sku_code: "NH-VAC-102",
      seller_id: sellerProfile2.seller_id,
      category_id: catSmartHome,
      title: "Робот-пылесос CleanBot S8 с лидаром",
      description:
        "Робот-пылесос с лазерной навигацией LiDAR, сухой и влажной уборкой, мощностью всасывания 5000 Па и управлением со смартфона.",
      attributes_json: JSON.stringify({
        Навигация: "LiDAR",
        Мощность: "5000 Па",
        Уборка: "Сухая + влажная",
      }),
      image_url: "/images/products/vacuum.webp",
      price: 19490,
      moderation_status: "published",
      moderation_comment: null,
      rating: 4.6,
      cellKey: "B-05-02-11",
      quantity: 9,
      reserved: 1,
    },
    {
      sku_code: "NH-COF-205",
      seller_id: sellerProfile2.seller_id,
      category_id: catCoffee,
      title: "Рожковая кофеварка BaristaHome 15 бар",
      description:
        "Компактная эспрессо-кофеварка с итальянской помпой 15 бар, капучинатором для молочной пенки и подогревом чашек.",
      attributes_json: JSON.stringify({
        Давление: "15 бар",
        Капучинатор: "Ручной",
        Объем: "1.2 л",
      }),
      image_url: "/images/products/coffe.webp",
      price: 12790,
      moderation_status: "published",
      moderation_comment: null,
      rating: 4.5,
      cellKey: "C-01-01-01",
      quantity: 12,
      reserved: 0,
    },
    {
      sku_code: "TM-FIT-309",
      seller_id: sellerProfile1.seller_id,
      category_id: catFitness,
      title: "Умные часы PulseTrack GPS AMOLED",
      description:
        "Спортивные смарт-часы с двухдиапазонным GPS, датчиком SpO2, влагозащитой 5 ATM и работой до 14 дней без подзарядки.",
      attributes_json: JSON.stringify({
        Экран: 'AMOLED 1.43"',
        GPS: "Да",
        Влагозащита: "5 ATM",
      }),
      image_url: "/images/products/watch.webp",
      price: 9490,
      moderation_status: "published",
      moderation_comment: null,
      rating: 4.8,
      cellKey: "C-03-04-06",
      quantity: 18,
      reserved: 0,
    },
    {
      sku_code: "NH-HUM-118",
      seller_id: sellerProfile2.seller_id,
      category_id: catSmartHome,
      title: "Умный увлажнитель воздуха MistPure 5L",
      description:
        "Ультразвуковой увлажнитель воздуха с верхним заливом, гигростатом, ночным режимом и фильтрацией воды.",
      attributes_json: JSON.stringify({
        Объем: "5 л",
        Площадь: "до 40 м²",
        Шум: "24 дБ",
      }),
      image_url: null,
      price: 4590,
      moderation_status: "pending_moderation",
      moderation_comment:
        "Направлена на ручную проверку (BR-A7: усиленная модерация продавца).",
      rating: 0.0,
      cellKey: "B-05-02-11",
      quantity: 10,
      reserved: 0,
    },
  ];

  // Карта соответствия артикула SKU -> product_id для формирования позиций заказов
  const productMap: Record<string, bigint> = {};
  for (const p of productsSeed) {
    // Проверяем существование товара по уникальному артикулу
    let existing = await prisma.product.findFirst({
      where: { sku_code: p.sku_code },
    });

    if (!existing) {
      // Создаем новую карточку товара в таблице products
      existing = await prisma.product.create({
        data: {
          seller_id: p.seller_id,
          category_id: p.category_id,
          sku_code: p.sku_code,
          title: p.title,
          description: p.description,
          attributes_json: p.attributes_json,
          image_url: p.image_url,
          price: p.price,
          moderation_status: p.moderation_status,
          moderation_comment: p.moderation_comment,
          rating: p.rating,
        },
      });
    } else {
      // Обновляем цену, рейтинг и фото через updateMany во избежание конфликта OUTPUT с триггером
      await prisma.product.updateMany({
        where: { product_id: existing.product_id },
        data: {
          image_url: p.image_url,
          price: p.price,
          rating: p.rating,
        },
      });
    }

    productMap[p.sku_code] = existing.product_id;

    // Идемпотентно создаем запись складского остатка в целевой ячейке
    const cellId = cellMap[p.cellKey];
    const existingInv = await prisma.inventory.findUnique({
      where: {
        product_id_cell_id: {
          product_id: existing.product_id,
          cell_id: cellId,
        },
      },
    });
    if (!existingInv) {
      // Вставляем начальный остаток и резерв товара в таблицу inventory
      await prisma.inventory.create({
        data: {
          product_id: existing.product_id,
          cell_id: cellId,
          quantity: p.quantity,
          reserved_quantity: p.reserved,
        },
      });
    }
  }

  // --------------------------------------------------------------------------
  // 8. Заявки на онбординг продавца:
  //    - 2 одобренные заявки (approved) для обоих существующих юрлиц продавца;
  //    - 1 заявка на рассмотрении (in_review) для демонстрации работы модератора.
  // --------------------------------------------------------------------------
  const onboardingSeed = [
    {
      inn: "7810456123",
      tax_status: "llc",
      legal_name: "ООО «ТехноМир СПб»",
      payout_requisites:
        "р/с 40702810400000123456 в ПАО Сбербанк, БИК 044030653",
      status: "approved",
      moderator_id: userMap["moderator@market.ru"],
      gov_checks_json: JSON.stringify({
        fssp: "passed",
        mvd_passport: "passed",
        rosfinmonitoring: "passed",
        checked_at: "2026-09-12T09:30:00Z",
        details: "ФССП: чисто; МВД: паспорт действителен; Росфинмониторинг: чисто.",
      }),
      decision_reason: "Документы проверены, выделено 6 складских ячеек.",
      decided_at: new Date("2026-09-12T10:00:00Z"),
    },
    {
      inn: "780512345678",
      tax_status: "ie",
      legal_name: "ИП Смирнов Д. В. (Nordic Home)",
      payout_requisites:
        "р/с 40802810900000654321 в АО «ТБанк», БИК 044525974",
      status: "approved",
      moderator_id: userMap["moderator@market.ru"],
      gov_checks_json: JSON.stringify({
        fssp: "passed",
        mvd_passport: "passed",
        rosfinmonitoring: "passed",
        checked_at: "2026-11-21T10:45:00Z",
        details: "ФССП: чисто; МВД: паспорт действителен; Росфинмониторинг: чисто.",
      }),
      decision_reason: "Заявка одобрена, выделено 6 складских ячеек.",
      decided_at: new Date("2026-11-21T11:20:00Z"),
    },
    {
      inn: "780199887766",
      tax_status: "self_employed",
      legal_name: "Самозанятый Смирнов Д. В. (Аксессуары)",
      payout_requisites:
        "р/с 40817810200000112233 в ПАО Сбербанк, БИК 044030653",
      status: "approved",
      moderator_id: userMap["moderator@market.ru"],
      gov_checks_json: JSON.stringify({
        fssp: "passed",
        mvd_passport: "passed",
        rosfinmonitoring: "passed",
        checked_at: "2026-12-01T09:15:00Z",
        details: "ФССП: чисто; МВД: паспорт действителен; Росфинмониторинг: чисто.",
      }),
      decision_reason: "Статус самозанятого подтвержден, выделено 6 ячеек.",
      decided_at: new Date("2026-12-01T09:40:00Z"),
    },
    {
      inn: "780598765432",
      tax_status: "ie",
      legal_name: "ИП Морозов Артем Владимирович",
      payout_requisites:
        "р/с 40802810100000998877 в ПАО ВТБ, БИК 044030704",
      status: "in_review",
      moderator_id: null,
      gov_checks_json: null,
      decision_reason: null,
      decided_at: null,
    },
  ];

  // Идемпотентно создаем заявки на онбординг продавцов по ИНН
  for (const app of onboardingSeed) {
    const existingApp = await prisma.onboardingApplication.findFirst({
      where: { inn: app.inn },
    });
    if (!existingApp) {
      // Вставляем запись заявки онбординга с декларациями и результатами госпроверок
      await prisma.onboardingApplication.create({
        data: {
          user_id: userMap["seller@market.ru"],
          moderator_id: app.moderator_id,
          tax_status: app.tax_status,
          inn: app.inn,
          legal_name: app.legal_name,
          payout_requisites: app.payout_requisites,
          documents_url: null,
          declarations_json: JSON.stringify({
            no_criminal_record: true,
            no_overdue_debt: true,
            no_bankruptcy: true,
            pd_consent_152fz: true,
          }),
          gov_checks_json: app.gov_checks_json,
          status: app.status,
          decision_reason: app.decision_reason,
          decided_at: app.decided_at,
        },
      });
    }
  }

  // --------------------------------------------------------------------------
  // 9. Демонстрационные заказы на разных стадиях + 1 заявка на возврат
  // --------------------------------------------------------------------------

  // Заказ №1: Прибыл на ПВЗ PVZ-SPB-01 с 6-значным кодом 482915 (готов к выдаче)
  const order1Number = "MP-2026-12-12-00041";
  const existingOrder1 = await prisma.order.findUnique({
    where: { order_number: order1Number },
  });
  if (!existingOrder1) {
    // Создаем заголовок заказа №1 в статусе arrived_pvz
    const order1 = await prisma.order.create({
      data: {
        order_number: order1Number,
        buyer_id: userMap["buyer@market.ru"],
        pvz_id: pvzMap["PVZ-SPB-01"],
        status: "arrived_pvz",
        payment_method: "online_escrow",
        delivery_fee: 0,
        discount_amount: 0,
        total_amount: 15480,
        pickup_code: "482915",
        pickup_code_used: false,
      },
    });
    // Добавляем товарные позиции заказа №1 (наушники и клавиатура)
    await prisma.orderItem.createMany({
      data: [
        {
          order_id: order1.order_id,
          product_id: productMap["TM-AUD-001"],
          cell_id: cellMap["A-01-02-04"],
          quantity: 1,
          unit_price: 8990,
          commission_rate: 8.5,
          item_status: "active",
        },
        {
          order_id: order1.order_id,
          product_id: productMap["TM-KEY-014"],
          cell_id: cellMap["A-02-01-08"],
          quantity: 1,
          unit_price: 6490,
          commission_rate: 7.0,
          item_status: "active",
        },
      ],
    });
    // Фиксируем замороженный эскроу-платеж по заказу №1
    await prisma.payment.create({
      data: {
        order_id: order1.order_id,
        gateway_name: "mock_yukassa",
        external_tx_id: "YK-SEED-20261212-00041",
        operation_type: "charge",
        amount: 15480,
        commission_amount: 1218.45,
        escrow_status: "frozen",
      },
    });
    // Создаем запись логистического отправления, прибывшего на ПВЗ
    await prisma.shipment.create({
      data: {
        order_id: order1.order_id,
        operator_id: userMap["logistics@market.ru"],
        pvz_worker_id: userMap["pvz@market.ru"],
        tracking_number: "TRK-SPB-00041",
        direction: "forward",
        status: "arrived_pvz",
        shipped_at: new Date("2026-12-12T13:00:00Z"),
        arrived_pvz_at: new Date("2026-12-13T08:40:00Z"),
      },
    });
  }

  // Заказ №2: Оплачен (эскроу), ожидает комплектации на складе (доставка на PVZ-SPB-02)
  const order2Number = "MP-2026-12-13-00052";
  const existingOrder2 = await prisma.order.findUnique({
    where: { order_number: order2Number },
  });
  if (!existingOrder2) {
    // Создаем заголовок оплаченного заказа №2
    const order2 = await prisma.order.create({
      data: {
        order_number: order2Number,
        buyer_id: userMap["buyer@market.ru"],
        pvz_id: pvzMap["PVZ-SPB-02"],
        status: "paid",
        payment_method: "online_escrow",
        delivery_fee: 290,
        discount_amount: 0,
        total_amount: 19780,
        pickup_code: null,
        pickup_code_used: false,
      },
    });
    // Добавляем позицию робота-пылесоса в заказ №2
    await prisma.orderItem.create({
      data: {
        order_id: order2.order_id,
        product_id: productMap["NH-VAC-102"],
        cell_id: cellMap["B-05-02-11"],
        quantity: 1,
        unit_price: 19490,
        commission_rate: 10.5,
        item_status: "active",
      },
    });
    // Фиксируем эскроу-оплату по заказу №2
    await prisma.payment.create({
      data: {
        order_id: order2.order_id,
        gateway_name: "mock_yukassa",
        external_tx_id: "YK-SEED-20261213-00052",
        operation_type: "charge",
        amount: 19780,
        commission_amount: 2046.45,
        escrow_status: "frozen",
      },
    });
    // Создаем логистическое отправление на этапе комплектации
    await prisma.shipment.create({
      data: {
        order_id: order2.order_id,
        direction: "forward",
        status: "picking",
      },
    });
  }

  // Заказ №3: Выдан покупателю на PVZ-SPB-01 + открыта 1 заявка на возврат
  const order3Number = "MP-2026-12-09-00018";
  let order3 = await prisma.order.findUnique({
    where: { order_number: order3Number },
  });
  if (!order3) {
    // Создаем заголовок выданного заказа №3 с погашенным кодом получения
    order3 = await prisma.order.create({
      data: {
        order_number: order3Number,
        buyer_id: userMap["buyer@market.ru"],
        pvz_id: pvzMap["PVZ-SPB-01"],
        status: "issued",
        payment_method: "online_escrow",
        delivery_fee: 0,
        discount_amount: 0,
        total_amount: 12790,
        pickup_code: "739104",
        pickup_code_used: true,
        issued_at: new Date("2026-12-11T17:20:00Z"),
      },
    });
    // Добавляем позицию кофеварки в заказ №3
    const order3Item = await prisma.orderItem.create({
      data: {
        order_id: order3.order_id,
        product_id: productMap["NH-COF-205"],
        cell_id: cellMap["C-01-01-01"],
        quantity: 1,
        unit_price: 12790,
        commission_rate: 12.0,
        item_status: "purchased",
      },
    });
    // Фиксируем завершенный платеж с расщепленным эскроу (released)
    await prisma.payment.create({
      data: {
        order_id: order3.order_id,
        gateway_name: "mock_yukassa",
        external_tx_id: "YK-SEED-20261209-00018",
        operation_type: "charge",
        amount: 12790,
        commission_amount: 1534.8,
        escrow_status: "released",
      },
    });
    // Создаем завершенное логистическое отправление по заказу №3
    await prisma.shipment.create({
      data: {
        order_id: order3.order_id,
        operator_id: userMap["logistics@market.ru"],
        pvz_worker_id: userMap["pvz@market.ru"],
        tracking_number: "TRK-SPB-00018",
        direction: "forward",
        status: "arrived_pvz",
        shipped_at: new Date("2026-12-10T10:00:00Z"),
        arrived_pvz_at: new Date("2026-12-11T09:15:00Z"),
      },
    });

    // Заявка на возврат по выданному заказу №3
    await prisma.returnRequest.create({
      data: {
        order_id: order3.order_id,
        order_item_id: order3Item.order_item_id,
        buyer_id: userMap["buyer@market.ru"],
        reason: "Неисправность / брак",
        buyer_comment:
          "Капучинатор не подает пар при первом включении, упаковка сохранена.",
        status: "created",
        refund_amount: 12790,
      },
    });
  }

  console.log("Заполнение БД MarketplaceDB успешно завершено!");
}

// Точка входа: запускаем seed-процедуру и гарантированно закрываем соединение с БД
main()
  .catch((err) => {
    console.error("Ошибка при выполнении seed:", err);
    process.exit(1);
  })
  .finally(async () => {
    // Освобождаем пул подключений Prisma Client
    await prisma.$disconnect();
  });
