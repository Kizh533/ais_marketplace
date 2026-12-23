"use client";

/**
 * Компонент модального окна увеличенного просмотра фотографии дефекта
 * с возможностью локального скачивания файла изображения.
 */

import React from "react";
import { Download, X } from "lucide-react";
import styles from "./PhotoModal.module.css";

/** Свойства модального окна просмотра изображения */
interface PhotoModalProps {
  src: string | null;
  title?: string;
  fileName?: string;
  onClose: () => void;
}

/**
 * Модальное окно просмотра прикрепленной фотографии дефекта в увеличенном виде
 * с возможностью скачать изображение на устройство.
 */
export default function PhotoModal({
  src,
  title = "Фотография дефекта",
  fileName = "return-defect-photo.png",
  onClose,
}: PhotoModalProps) {
  // Не рендерим модальное окно, если URL изображения не передан
  if (!src) return null;

  return (
    /* Затемненная подложка; клик по фону закрывает модальное окно */
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      {/* Контейнер диалога; блокируем всплытие клика, чтобы окно не закрывалось при нажатии внутри */}
      <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
        {/* Шапка модального окна с заголовком и кнопкой закрытия */}
        <div className={styles.header}>
          <h3 className={styles.title}>{title}</h3>
          {/* Обработчик закрытия окна по нажатию на иконку крестика */}
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            aria-label="Закрыть просмотр"
          >
            <X size={18} />
          </button>
        </div>

        {/* Основная область предварительного просмотра фотографии */}
        <div className={styles.body}>
          <img src={src} alt={title} className={styles.img} />
        </div>

        {/* Нижняя панель действий: скачивание изображения и закрытие диалога */}
        <div className={styles.footer}>
          <a href={src} download={fileName} className={styles.downloadBtn}>
            <Download size={15} /> Скачать фото
          </a>
          {/* Кнопка закрытия модального окна */}
          <button type="button" className={styles.cancelBtn} onClick={onClose}>
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
}
