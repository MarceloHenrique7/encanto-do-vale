import { useEffect, useMemo, useState } from 'react'

import {
  useCatalogCategories,
  useCatalogPromotions,
} from '@/features/catalog/catalogStore'
import { formatCurrency, truncateText } from '@/lib/formatters'
import { trackMetaEvent } from '@/lib/metaPixel'
import type { Product } from '@/domain/catalog'
import { FiArrowRight, FiCheck, FiImage, FiPlus, FiSearch, FiTag, FiX } from 'react-icons/fi'

type CardapioProps = {
  products: Product[]
  onAddToCart: (
    productId: string,
    optionId: string | undefined,
    quantity: number,
    extras?: string[],
  ) => boolean
}

type CampaignHighlight = {
  id: string
  type: 'voucher' | 'coupon' | 'gift' | 'announcement'
  name: string
  headline: string
  description: string
  benefit: string
  partnerName: string
  imageSrc: string
  publicCouponCode: string
  endAt?: string
}

function normalizeSearch(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
}

export default function Cardapio({ products, onAddToCart }: CardapioProps) {
  const categories = useCatalogCategories()
  const promotions = useCatalogPromotions()
  const [selectedCategoryId, setSelectedCategoryId] = useState('todos')
  const [selectedOptionIds, setSelectedOptionIds] = useState<Record<string, string>>({})
  const [selectedQuantities, setSelectedQuantities] = useState<Record<string, number>>({})
  const [confirmingProductId, setConfirmingProductId] = useState<string | null>(null)
  const [selectedExtras, setSelectedExtras] = useState<Record<string, string[]>>({})
  const [cartError, setCartError] = useState('')
  const [search, setSearch] = useState('')
  const [addedProduct, setAddedProduct] = useState<{ name: string } | null>(null)
  const [campaignHighlights, setCampaignHighlights] = useState<CampaignHighlight[]>([])

  useEffect(() => {
    if (!addedProduct) return
    const timer = window.setTimeout(() => setAddedProduct(null), 2800)
    return () => window.clearTimeout(timer)
  }, [addedProduct])

  useEffect(() => {
    if (!confirmingProductId) return
    const activeElement = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    document.querySelector<HTMLButtonElement>('.product-confirmation-close')?.focus()
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setConfirmingProductId(null)
        setCartError('')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
      if (activeElement instanceof HTMLElement) activeElement.focus()
    }
  }, [confirmingProductId])

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/campaign-highlights', { signal: controller.signal })
      .then((response) => response.ok ? response.json() : { campaigns: [] })
      .then((data) => {
        if (Array.isArray(data.campaigns)) {
          setCampaignHighlights(data.campaigns.slice(0, 2))
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setCampaignHighlights([])
      })
    return () => controller.abort()
  }, [])

  function formatProductPrice(product: Product): string {
    if (product.fulfillmentType === 'entrega-pronta') {
      return formatCurrency(product.basePrice)
    }
    return `A partir de ${formatCurrency(product.basePrice)}`
  }

  function getSelectedOption(product: Product) {
    if (!product.options?.length) {
      return undefined
    }

    const selectedOptionId = selectedOptionIds[product.id]

    if (selectedOptionId) {
      return product.options.find((option) => option.id === selectedOptionId)
    }

    return undefined
  }

  function getUnitPrice(product: Product) {
    const base = getSelectedOption(product)?.price ?? product.basePrice
    const extras = selectedExtras[product.id] ?? []
    const extrasSum = (product.extras ?? []).reduce((sum, extra) => {
      return sum + (extras.includes(extra.id) ? extra.price : 0)
    }, 0)

    return base + extrasSum
  }

  function getProductExtraGroups(product: Product) {
    const extras = product.extras ?? []
    const groupedIds = new Set(
      (product.extraGroups ?? []).flatMap((group) => group.extraIds),
    )
    const groups = (product.extraGroups ?? []).flatMap((group) => {
      const groupExtras = group.extraIds.flatMap((extraId) => {
        const extra = extras.find((entry) => entry.id === extraId)
        return extra ? [extra] : []
      })
      if (!groupExtras.length) return []
      return [{ ...group, extras: groupExtras }]
    })
    const ungroupedExtras = extras.filter((extra) => !groupedIds.has(extra.id))

    if (ungroupedExtras.length) {
      groups.push({
        id: 'outros-adicionais',
        label: groups.length ? 'Outros adicionais' : 'Adicionais',
        minSelections: 0,
        maxSelections: ungroupedExtras.length,
        extraIds: ungroupedExtras.map((extra) => extra.id),
        extras: ungroupedExtras,
      })
    }
    return groups
  }

  function toggleExtra(
    product: Product,
    groupId: string,
    extraId: string,
    checked: boolean,
  ) {
    const group = getProductExtraGroups(product).find((entry) => entry.id === groupId)
    if (!group) return

    setSelectedExtras((current) => {
      const currentList = current[product.id] ?? []
      const selectedInGroup = currentList.filter((id) => group.extraIds.includes(id))
      let next = currentList

      if (!checked) {
        next = currentList.filter((id) => id !== extraId)
      } else if (group.maxSelections === 1) {
        next = [...currentList.filter((id) => !group.extraIds.includes(id)), extraId]
      } else if (selectedInGroup.length < group.maxSelections) {
        next = [...currentList, extraId]
      }

      return { ...current, [product.id]: [...new Set(next)] }
    })
    setCartError('')
  }

  function getExtraGroupError(product: Product) {
    const selected = selectedExtras[product.id] ?? []
    for (const group of getProductExtraGroups(product)) {
      const count = selected.filter((id) => group.extraIds.includes(id)).length
      if (count > group.maxSelections) {
        return `Escolha no máximo ${group.maxSelections} item(ns) em “${group.label}”.`
      }
    }
    return ''
  }

  function getSelectedQuantity(productId: string) {
    return selectedQuantities[productId] ?? 1
  }

  function closeConfirmation() {
    setConfirmingProductId(null)
    setCartError('')
  }

  function openConfirmation(product: Product) {
    setConfirmingProductId(product.id)
    trackMetaEvent('ViewContent', {
      content_ids: [product.id],
      content_name: product.name,
      content_type: 'product',
      currency: 'BRL',
      value: product.basePrice,
    })
  }

  function resetFilters() {
    setSelectedCategoryId('todos')
    setSearch('')
  }

  const categoryCounts = useMemo(() => {
    return categories.reduce<Record<string, number>>((accumulator, category) => {
      if (category.id === 'destaques') {
        accumulator[category.id] = products.filter((product) => product.isFeatured).length
        return accumulator
      }

      accumulator[category.id] = products.filter((product) =>
        product.categoryIds.includes(category.id),
      ).length
      return accumulator
    }, {})
  }, [categories, products])

  const visibleCategories = useMemo(
    () => categories.filter((category) => (categoryCounts[category.id] ?? 0) > 0),
    [categories, categoryCounts],
  )

  useEffect(() => {
    if (
      selectedCategoryId !== 'todos' &&
      !visibleCategories.some((category) => category.id === selectedCategoryId)
    ) {
      setSelectedCategoryId('todos')
    }
  }, [selectedCategoryId, visibleCategories])

  const query = normalizeSearch(search)
  const visibleProducts = useMemo(() => products.filter((product) => {
    const matchesCategory = selectedCategoryId === 'todos' ||
      (selectedCategoryId === 'destaques'
        ? product.isFeatured
        : product.categoryIds.includes(selectedCategoryId))
    return matchesCategory &&
      (!query || normalizeSearch(`${product.name} ${product.description} ${product.primaryCategoryLabel}`).includes(query))
  }), [products, query, selectedCategoryId])

  const productSections = useMemo(() => {
    if (query) return [{
      id: 'busca',
      name: 'Resultados da busca',
      description: '',
      products: visibleProducts,
    }]
    if (selectedCategoryId !== 'todos') {
      const selectedCategory = categories.find(
        (category) => category.id === selectedCategoryId,
      )
      return visibleProducts.length
        ? [{
            id: selectedCategoryId,
            name: selectedCategory?.name ?? 'Produtos',
            description: selectedCategory?.shortLabel ?? '',
            products: visibleProducts,
          }]
        : []
    }

    const assignedProductIds = new Set<string>()
    const sections = categories.flatMap((category) => {
      if (category.id === 'destaques') return []
      const categoryProducts = products.filter(
        (product) =>
          !assignedProductIds.has(product.id) &&
          product.categoryIds.includes(category.id),
      )
      categoryProducts.forEach((product) => assignedProductIds.add(product.id))
      if (!categoryProducts.length) return []
      return [{
        id: category.id,
        name: category.name,
        description: category.shortLabel,
        products: categoryProducts,
      }]
    })

    const uncategorizedProducts = products.filter(
      (product) => !assignedProductIds.has(product.id),
    )
    if (uncategorizedProducts.length) {
      sections.push({
        id: 'outros-produtos',
        name: 'Outros produtos',
        description: 'Mais sabores disponiveis',
        products: uncategorizedProducts,
      })
    }
    return sections
  }, [categories, products, query, selectedCategoryId, visibleProducts])
  const featuredProduct = products.find((product) => product.isFeatured && product.imageSrc)
    ?? products.find((product) => product.imageSrc)
  const confirmingProduct =
    products.find((product) => product.id === confirmingProductId) ?? null
  const confirmingExtraGroups = useMemo(
    () => (confirmingProduct ? getProductExtraGroups(confirmingProduct) : []),
    [confirmingProduct],
  )
  const visiblePromotions = useMemo(
    () => promotions.flatMap((promotion) => {
      const product = products.find((item) => item.id === promotion.productId)
      return promotion.isActive && product
        ? [{ ...promotion, product }]
        : []
    }),
    [products, promotions],
  )

  return (
    <main id="cardapio" className="menu-app">
      <section className="premium-hero" aria-labelledby="premium-menu-title">
        <div className="premium-hero-copy">
          <span>Confeitaria artesanal · Petrolina</span>
          <h1 id="premium-menu-title">Um doce momento.</h1>
          <p>Bolos, sobremesas e presentes feitos para celebrar.</p>
          <a href="#encomende">Explorar cardápio</a>
        </div>
        {featuredProduct ? (
          <button type="button" className="premium-hero-product" onClick={() => openConfirmation(featuredProduct)}>
            <img src={featuredProduct.imageSrc} alt="" fetchPriority="high" />
            <span><strong>{featuredProduct.name}</strong><FiPlus aria-hidden="true" /></span>
          </button>
        ) : null}
      </section>
      {campaignHighlights.length ? (
        <section
          className={`campaign-heroHighlights is-${campaignHighlights.length}`}
          aria-label="Campanhas em destaque"
        >
          <header>
            <span>Acontecendo agora</span>
            <small>{campaignHighlights.length === 1 ? '1 novidade' : '2 novidades'}</small>
          </header>
          <div>
            {campaignHighlights.map((campaign) => (
              <article className="campaign-heroCard" key={campaign.id}>
                {campaign.imageSrc ? (
                  <img src={campaign.imageSrc} alt="" loading="eager" decoding="async" />
                ) : (
                  <span className="campaign-heroCardPlaceholder"><FiTag /></span>
                )}
                <div>
                  <small>{campaign.partnerName || 'Encanto do Vale'}</small>
                  <h2>{campaign.headline || campaign.name}</h2>
                  <p>{campaign.benefit || campaign.description}</p>
                  <footer>
                    {campaign.publicCouponCode ? (
                      <code>Use {campaign.publicCouponCode}</code>
                    ) : (
                      <span>Oferta por tempo limitado</span>
                    )}
                    <a href="#encomende">Ver cardápio <FiArrowRight /></a>
                  </footer>
                </div>
              </article>
            ))}
          </div>
        </section>
      ) : null}
      <section className="menu-workspace" id="encomende">
        <div className="catalog-heading">
          <h2>Cardápio</h2>
          <div className="premium-search">
            <FiSearch aria-hidden="true" />
            <input type="search" aria-label="Buscar no cardápio" placeholder="Buscar no cardápio" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
        </div>
        <div className="menu-categoryRail" aria-label="Categorias do cardápio">
          <button
            type="button"
            className={`menu-categoryChip${selectedCategoryId === 'todos' ? ' is-active' : ''}`}
            aria-pressed={selectedCategoryId === 'todos'}
            onClick={() => setSelectedCategoryId('todos')}
          >
            <span className="menu-categoryName">Todos</span>
            <small>{products.length}</small>
          </button>

          {visibleCategories.map((category) => (
            <button
              type="button"
              className={`menu-categoryChip${selectedCategoryId === category.id ? ' is-active' : ''}`}
              aria-pressed={selectedCategoryId === category.id}
              key={category.id}
              onClick={() => setSelectedCategoryId(category.id)}
            >
              <span className="menu-categoryName">{category.name}</span>
              <small>{categoryCounts[category.id] ?? 0}</small>
            </button>
          ))}
        </div>

        {visiblePromotions.length && !query && selectedCategoryId === 'todos' ? (
          <section className="menu-promotions" aria-label="Ofertas em destaque">
            <div className="menu-promotionsHeading">
              <div><span>Escolhas especiais</span><h2>Ofertas para pedir agora</h2></div>
              <small>{visiblePromotions.length} destaque(s)</small>
            </div>
            <div className="menu-promotionRail">
              {visiblePromotions.map((promotion) => (
                <button
                  type="button"
                  className={`menu-promotionCard is-${promotion.tone}`}
                  key={promotion.id}
                  onClick={() => openConfirmation(promotion.product)}
                >
                  <span className="menu-promotionCopy">
                    <small>{promotion.eyebrow}</small>
                    <strong>{promotion.title}</strong>
                    <span>{promotion.subtitle}</span>
                    <b>{promotion.ctaLabel} <FiArrowRight /></b>
                  </span>
                  <span className="menu-promotionMedia">
                    {(promotion.imageSrc || promotion.product.imageSrc) ? (
                      <img src={promotion.imageSrc || promotion.product.imageSrc} alt="" />
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {visibleProducts.length ? (
          <div className="menu-categorySections">
            {productSections.map((section) => (
              <section
                className="menu-categorySection"
                id={`categoria-${section.id}`}
                key={section.id}
              >
                <header className="menu-categorySectionHeader">
                  <div>
                    <h3>{section.name}</h3>
                    {section.description ? <p>{section.description}</p> : null}
                  </div>
                  <small>
                    {section.products.length}{' '}
                    {section.products.length === 1 ? 'item' : 'itens'}
                  </small>
                </header>
                <div className="menu-grid">
            {section.products.map((product) => (
              <article
                className={`menu-card${product.isPromo ? ' menu-card--promo' : ''}${product.isAvailable ? '' : ' menu-card--unavailable'}`}
                key={product.id}
              >
                <button
                  type="button"
                  className="menu-card-open"
                  onClick={() => openConfirmation(product)}
                >
                  <span className="menu-card-imageWrap">
                    {product.imageSrc ? (
                      <img
                        src={product.imageSrc}
                        alt=""
                        className="menu-card-image"
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <span className="menu-card-placeholder"><FiImage aria-hidden="true" /></span>
                    )}

                    {product.isPromo ? (
                      <span className="menu-card-badge">Oferta</span>
                    ) : null}
                  </span>

                  <span className="menu-card-content">
                    <span className="menu-card-topline">
                      <span className="menu-card-category">
                        {product.primaryCategoryLabel}
                      </span>
                      <span
                        className={`menu-card-status menu-card-status--${product.fulfillmentType}`}
                      >
                        {product.fulfillmentType === 'encomenda'
                          ? 'Encomenda'
                          : 'Pronta'}
                      </span>
                    </span>

                    <strong className="menu-card-title">{product.name}</strong>
                    <span className="menu-card-description">
                      {truncateText(product.description)}
                    </span>
                    {product.options?.length || product.extras?.length ? (
                      <span className="menu-card-capabilities">
                        {product.options?.length ? (
                          <span>{product.options.length} {product.options.length === 1 ? 'opção' : 'opções'}</span>
                        ) : null}
                        {product.extras?.length ? (
                          <span>{product.extras.length} {product.extras.length === 1 ? 'complemento' : 'complementos'}</span>
                        ) : null}
                      </span>
                    ) : null}
                    <span className="menu-card-footer">
                      <span>
                        <small>{product.fulfillmentType === 'encomenda' ? 'A partir de' : 'Preço'}</small>
                        <strong className="menu-card-price">
                          {formatCurrency(product.basePrice)}
                        </strong>
                      </span>
                      <span className="menu-card-actionLabel">
                        {product.options?.length || product.extras?.length ? 'Personalizar' : 'Ver item'}
                      </span>
                      <span
                        className={`menu-card-quickAction${product.isAvailable ? '' : ' is-disabled'}`}
                      >
                        {product.isAvailable ? <FiPlus /> : 'Indisponível'}
                      </span>
                    </span>
                  </span>
                </button>
              </article>
            ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="menu-emptyState">
            <strong>{query ? 'Nenhum produto para essa busca.' : 'Nenhum produto disponível nesta categoria.'}</strong>
            <button type="button" onClick={resetFilters}>
              Ver cardápio completo
            </button>
          </div>
        )}
      </section>
      <div className="premium-cart-announcement" role="status">
        {addedProduct ? <span><FiCheck aria-hidden="true" /> {addedProduct.name} na sacola</span> : null}
      </div>

      {confirmingProduct ? (
        <div className="product-confirmation-overlay">
          <button
            type="button"
            className="product-confirmation-backdrop"
            aria-label="Fechar confirmacao do produto"
            onClick={closeConfirmation}
          />

          <div
            className="product-confirmation-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-confirmation-title"
          >
            <div className="product-confirmation-media">
              {confirmingProduct.imageSrc ? (
                <img
                  src={confirmingProduct.imageSrc}
                  alt={confirmingProduct.name}
                  className="product-confirmation-image"
                  decoding="async"
                />
              ) : (
                <div className="product-confirmation-placeholder">
                  imagem do produto
                </div>
              )}
            </div>

            <div className="product-confirmation-content">
              <div className="product-confirmation-header">
                <span className="product-confirmation-panelTitle">
                  Detalhes do produto
                </span>
                <button
                  type="button"
                  className="product-confirmation-close"
                  onClick={closeConfirmation}
                  aria-label="Fechar detalhes"
                >
                  <FiX aria-hidden="true" />
                </button>
              </div>

              <span className="menu-card-category">
                {confirmingProduct.primaryCategoryLabel}
              </span>
              <h3 id="product-confirmation-title">{confirmingProduct.name}</h3>
              <strong className="product-confirmation-price">
                {formatProductPrice(confirmingProduct)}
              </strong>
              <p className="product-confirmation-description">
                {confirmingProduct.description}
              </p>

              <div className="menu-card-fulfillment">
                <span
                  className={`menu-card-fulfillmentBadge menu-card-fulfillmentBadge--${confirmingProduct.fulfillmentType}`}
                >
                  {confirmingProduct.fulfillmentType === 'encomenda'
                    ? 'Encomenda'
                    : 'Pronta entrega'}
                </span>
                <span className="menu-card-fulfillmentText">
                  {confirmingProduct.fulfillmentType === 'encomenda'
                    ? 'feito sob pedido com prazo combinado'
                    : 'produto pensado para entrega mais agil'}
                </span>
              </div>

              {confirmingProduct.options?.length ? (
                <div className="menu-card-optionGroup">
                  <label className="menu-card-field">
                    <span>Opcao *</span>
                    <select
                      value={getSelectedOption(confirmingProduct)?.id ?? ''}
                      onChange={(event) =>
                        setSelectedOptionIds((current) => ({
                          ...current,
                          [confirmingProduct.id]: event.target.value,
                        }))
                      }
                    >
                      <option value="">Selecione uma opção</option>
                      {confirmingProduct.options.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label} - {formatCurrency(option.price)}
                        </option>
                      ))}
                    </select>
                  </label>

                  {getSelectedOption(confirmingProduct)?.quantityLabel ? (
                    <span className="menu-card-fulfillmentText">
                      {getSelectedOption(confirmingProduct)?.quantityLabel}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {confirmingProduct.extras?.length ? (
                <div className="menu-extraGroups">
                  {confirmingExtraGroups.map((group) => {
                    const selected = selectedExtras[confirmingProduct.id] ?? []
                    const selectedCount = selected.filter((id) =>
                      group.extraIds.includes(id),
                    ).length
                    const limitReached = selectedCount >= group.maxSelections
                    return (
                      <section className="menu-extraGroup" key={group.id}>
                        <header>
                          <div>
                            <strong>{group.label}</strong>
                            <small>
                              Opcional
                            </small>
                          </div>
                          <span>
                            {group.maxSelections === 1
                              ? 'Escolha 1'
                              : `Escolha até ${group.maxSelections}`}
                          </span>
                        </header>
                        <div className="menu-card-extras">
                          {group.extras.map((extra) => {
                            const isSelected = selected.includes(extra.id)
                            return (
                              <label key={extra.id} className={`menu-extra${isSelected ? ' is-selected' : ''}`}>
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  disabled={!isSelected && limitReached && group.maxSelections > 1}
                                  onChange={(event) =>
                                    toggleExtra(
                                      confirmingProduct,
                                      group.id,
                                      extra.id,
                                      event.target.checked,
                                    )
                                  }
                                />
                                <span>{extra.label}</span>
                                <strong>+ {formatCurrency(extra.price)}</strong>
                              </label>
                            )
                          })}
                        </div>
                        <small className="menu-extraGroupCount">
                          {selectedCount} de {group.maxSelections} selecionado(s)
                        </small>
                      </section>
                    )
                  })}
                </div>
              ) : null}

              <div className="product-confirmation-actions">
                <div className="product-quantityRow">
                  <span>Quantidade</span>
                  <div className="product-quantityStepper">
                    <button
                      type="button"
                      disabled={getSelectedQuantity(confirmingProduct.id) <= 1}
                      onClick={() =>
                        setSelectedQuantities((current) => ({
                          ...current,
                          [confirmingProduct.id]: Math.max(
                            1,
                            getSelectedQuantity(confirmingProduct.id) - 1,
                          ),
                        }))
                      }
                    >
                      −
                    </button>
                    <strong>{getSelectedQuantity(confirmingProduct.id)}</strong>
                    <button
                      type="button"
                      disabled={getSelectedQuantity(confirmingProduct.id) >= 10}
                      onClick={() =>
                        setSelectedQuantities((current) => ({
                          ...current,
                          [confirmingProduct.id]: Math.min(
                            10,
                            getSelectedQuantity(confirmingProduct.id) + 1,
                          ),
                        }))
                      }
                    >
                      +
                    </button>
                  </div>
                </div>

                <p className="menu-card-total">
                  Total: {formatCurrency(
                    getUnitPrice(confirmingProduct) *
                      getSelectedQuantity(confirmingProduct.id),
                  )}
                </p>

                <div className="product-confirmation-buttons">
                  <button
                    type="button"
                    className="product-confirmation-secondary"
                    onClick={closeConfirmation}
                  >
                    Continuar vendo
                  </button>
                  <button
                    type="button"
                    className={`menu-card-cartButton${confirmingProduct.isAvailable ? '' : ' is-disabled'}`}
                    onClick={() => {
                      const groupError = getExtraGroupError(confirmingProduct)
                      if (groupError) {
                        setCartError(groupError)
                        return
                      }
                      const wasAdded = onAddToCart(
                        confirmingProduct.id,
                        getSelectedOption(confirmingProduct)?.id,
                        getSelectedQuantity(confirmingProduct.id),
                        selectedExtras[confirmingProduct.id] ?? [],
                      )

                      if (!wasAdded) {
                        setCartError(
                          confirmingProduct.options?.length &&
                            !getSelectedOption(confirmingProduct)
                            ? 'Selecione uma opção antes de adicionar.'
                            : 'Não foi possível adicionar este item. Atualize a página e tente novamente.',
                        )
                        return
                      }

                      trackMetaEvent('AddToCart', {
                        content_ids: [confirmingProduct.id],
                        content_name: confirmingProduct.name,
                        content_type: 'product',
                        contents: [{
                          id: confirmingProduct.id,
                          quantity: getSelectedQuantity(confirmingProduct.id),
                          item_price: getUnitPrice(confirmingProduct),
                        }],
                        currency: 'BRL',
                        value:
                          getUnitPrice(confirmingProduct) *
                          getSelectedQuantity(confirmingProduct.id),
                      })

                      setSelectedExtras((current) => ({
                        ...current,
                        [confirmingProduct.id]: [],
                      }))
                      setSelectedQuantities((current) => ({
                        ...current,
                        [confirmingProduct.id]: 1,
                      }))
                      setAddedProduct({ name: confirmingProduct.name })
                      closeConfirmation()
                    }}
                    disabled={!confirmingProduct.isAvailable}
                  >
                    {confirmingProduct.isAvailable
                      ? 'Adicionar à sacola'
                      : 'Item indisponivel'}
                  </button>
                </div>
                {cartError ? (
                  <p className="menu-card-addError" role="alert">
                    {cartError}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  )
}
