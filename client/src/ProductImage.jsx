import React, { useEffect, useState } from 'react';

export function getProductImages(product) {
  const uploaded = image => /^\/uploads\/[A-Za-z0-9._-]+$/.test(String(image || ''));
  const images = Array.isArray(product.images) ? product.images.filter(uploaded) : [];
  return images.length ? images : uploaded(product.image) ? [product.image] : [];
}

export default function ProductImage({ product, className = '', alt = '' }) {
  const image = getProductImages(product)[0];
  const [failed, setFailed] = useState(false);

  useEffect(() => setFailed(false), [image]);

  return (
    <div className={`product-art ${className}`}>
      {image && !failed ? (
        <img src={image} alt={alt} loading="lazy" onError={() => setFailed(true)} />
      ) : product.emoji ? (
        <span aria-hidden="true">{product.emoji}</span>
      ) : (
        <svg className="product-placeholder" viewBox="0 0 48 48" aria-hidden="true">
          <rect x="7" y="9" width="34" height="30" rx="3" />
          <circle cx="18" cy="19" r="3" />
          <path d="m9 34 10-9 6 5 5-4 9 8" />
        </svg>
      )}
    </div>
  );
}
