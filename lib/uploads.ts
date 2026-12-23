/**
 * Серверный модуль безопасного сохранения загружаемых файлов на диск
 * (PDF-документы продавцов при онбординге и фотографии дефектов при возвратах).
 *
 * Выполняет проверку расширения, MIME-типа и максимального размера файла,
 * формирует уникальное имя файла и сохраняет его в public/uploads/<subfolder>/.
 */

import path from "path";
import crypto from "crypto";
import { mkdir, writeFile } from "fs/promises";

/** Параметры валидации и маршрутизации сохраняемого на диск файла */
interface SaveFileOptions {
  subfolder: "onboarding" | "returns" | "products";
  allowedExtensions: string[];
  allowedMimePrefixes: string[];
  maxBytes: number;
}

/**
 * Сохраняет загруженный File из FormData в каталог public/uploads/<subfolder>/
 * и возвращает относительный веб-путь вида /uploads/<subfolder>/<unique-name>.
 */
export async function saveUploadedFile(
  file: File,
  options: SaveFileOptions
): Promise<{ url: string } | { error: string }> {
  // Проверяем, что файл не пустой и не превышает максимально допустимый размер
  if (file.size <= 0) {
    return { error: "Загружаемый файл пуст." };
  }
  if (file.size > options.maxBytes) {
    const maxMb = Math.round(options.maxBytes / (1024 * 1024));
    return { error: `Размер файла превышает допустимый лимит (${maxMb} МБ).` };
  }

  // Извлекаем расширение и MIME-тип файла в нижнем регистре
  const ext = path.extname(file.name || "").toLowerCase();
  const mime = (file.type || "").toLowerCase();

  // Сверяем расширение и MIME-префикс с белым списком разрешенных форматов
  const extOk = options.allowedExtensions.includes(ext);
  const mimeOk =
    mime === "" ||
    options.allowedMimePrefixes.some((prefix) => mime.startsWith(prefix));

  if (!extOk || !mimeOk) {
    return {
      error: `Недопустимый формат файла. Разрешены: ${options.allowedExtensions.join(", ")}.`,
    };
  }

  // Генерируем безопасное уникальное имя файла без пользовательских спецсимволов
  const uniqueName = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`;
  const targetDir = path.join(
    process.cwd(),
    "public",
    "uploads",
    options.subfolder
  );

  // Гарантируем существование целевого каталога и записываем бинарное содержимое на диск
  await mkdir(targetDir, { recursive: true });
  const arrayBuffer = await file.arrayBuffer();
  await writeFile(path.join(targetDir, uniqueName), Buffer.from(arrayBuffer));

  // Возвращаем публичный относительный URL для сохранения в БД и отображения на клиенте
  return { url: `/uploads/${options.subfolder}/${uniqueName}` };
}
