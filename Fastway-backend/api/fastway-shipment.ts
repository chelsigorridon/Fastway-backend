import type { VercelRequest, VercelResponse } from "@vercel/node"

const FASTWAY_API_URL = "https://api.portal.fastway.co.za"

type ShipmentCustomer = {
    name: string
    surname: string
    phone: string
    email: string
    address: string
    suburb: string
    city: string
    province: string
    postcode: string
}

type ShipmentItem = {
    name: string
    quantity: number
    weightKg?: number
}

type ShipmentRequest = {
    orderId: string
    customer: ShipmentCustomer
    items: ShipmentItem[]
    serviceCode: string
    declaredValue: number
}

function safeEqual(left: string, right: string) {
    if (left.length !== right.length) return false
    let difference = 0
    for (let index = 0; index < left.length; index += 1) {
        difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
    }
    return difference === 0
}

function clean(value: unknown, maxLength = 200) {
    return typeof value === "string" ? value.trim().slice(0, maxLength) : ""
}

function validateRequest(input: unknown): ShipmentRequest {
    const body = (input ?? {}) as Partial<ShipmentRequest>
    const customer = (body.customer ?? {}) as Partial<ShipmentCustomer>
    const orderId = clean(body.orderId, 100)
    const serviceCode = clean(body.serviceCode, 50)
    const items = Array.isArray(body.items) ? body.items : []

    const validatedCustomer: ShipmentCustomer = {
        name: clean(customer.name, 100),
        surname: clean(customer.surname, 100),
        phone: clean(customer.phone, 50),
        email: clean(customer.email, 100).toLowerCase(),
        address: clean(customer.address, 300),
        suburb: clean(customer.suburb, 100),
        city: clean(customer.city, 100),
        province: clean(customer.province, 100),
        postcode: clean(customer.postcode, 10),
    }

    if (!/^HLD-[A-Za-z0-9-]+$/.test(orderId)) {
        throw new Error("Invalid order reference")
    }
    if (!serviceCode) throw new Error("A Fastway service code is required")
    if (
        !validatedCustomer.name ||
        !validatedCustomer.surname ||
        !validatedCustomer.phone ||
        !validatedCustomer.email ||
        !validatedCustomer.address ||
        !validatedCustomer.suburb ||
        !validatedCustomer.city ||
        !validatedCustomer.province ||
        !/^\d{4}$/.test(validatedCustomer.postcode)
    ) {
        throw new Error("Complete delivery details are required")
    }
    if (!items.length) throw new Error("At least one parcel item is required")

    return {
        orderId,
        customer: validatedCustomer,
        serviceCode,
        declaredValue: Math.max(0, Number(body.declaredValue) || 0),
        items: items.map((item) => ({
            name: clean(item?.name, 100) || "Hole Lotta Dough treats",
            quantity: Math.max(1, Math.floor(Number(item?.quantity) || 1)),
            weightKg: Math.max(0, Number(item?.weightKg) || 0),
        })),
    }
}

function nextBusinessDay() {
    const now = new Date()
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Johannesburg",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        weekday: "short",
    }).formatToParts(now)
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
    const base = new Date(`${values.year}-${values.month}-${values.day}T06:00:00.000Z`)

    do {
        base.setUTCDate(base.getUTCDate() + 1)
    } while (base.getUTCDay() === 0 || base.getUTCDay() === 6)

    return base.toISOString()
}

function objectValue(value: unknown) {
    return value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : undefined
}

function unwrapData(value: unknown) {
    const record = objectValue(value)
    return objectValue(record?.data) ?? record
}

function firstValue(
    record: Record<string, unknown> | undefined,
    keys: string[]
) {
    for (const key of keys) {
        const value = record?.[key]
        if (typeof value === "string" || typeof value === "number") return value
    }
    return undefined
}

function findUrl(value: unknown): string | undefined {
    if (typeof value === "string" && /^https?:\/\//i.test(value)) return value
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = findUrl(item)
            if (found) return found
        }
    }
    const record = objectValue(value)
    if (record) {
        for (const key of ["url", "signed_url", "download_url", "label_url"]) {
            const candidate = record[key]
            if (typeof candidate === "string" && /^https?:\/\//i.test(candidate)) {
                return candidate
            }
        }
        for (const nested of Object.values(record)) {
            const found = findUrl(nested)
            if (found) return found
        }
    }
    return undefined
}

async function fastwayRequest(path: string, apiKey: string, init?: RequestInit) {
    const response = await fetch(`${FASTWAY_API_URL}${path}`, {
        ...init,
        headers: {
            Accept: "application/json",
            Authorization: `Bearer ${apiKey}`,
            ...(init?.body ? { "Content-Type": "application/json" } : {}),
            ...(init?.headers ?? {}),
        },
    })
    const text = await response.text()
    const data = text ? JSON.parse(text) : null

    if (!response.ok) {
        console.error("Fastway shipment API error", response.status, data)
        throw new Error(`Fastway request failed with status ${response.status}`)
    }

    return data as unknown
}

export default async function handler(
    request: VercelRequest,
    response: VercelResponse
) {
    response.setHeader("Cache-Control", "no-store")

    if (request.method !== "POST") {
        return response.status(405).json({ error: "Only POST is allowed." })
    }

    try {
        const apiKey = process.env.FASTWAY_API_KEY?.trim() || ""
        const internalSecret = process.env.SHIPMENT_WEBHOOK_SECRET?.trim() || ""
        const authorization = request.headers.authorization || ""
        const suppliedSecret = authorization.startsWith("Bearer ")
            ? authorization.slice(7)
            : ""

        if (!apiKey || !internalSecret) {
            console.error("Fastway shipment environment variables are incomplete.")
            return response.status(500).json({ error: "Shipping is not configured." })
        }
        if (!safeEqual(suppliedSecret, internalSecret)) {
            return response.status(401).json({ error: "Unauthorized." })
        }

        const shipment = validateRequest(request.body)
        const collectionDate = nextBusinessDay()
        const totalWeight = Math.max(
            1,
            shipment.items.reduce(
                (sum, item) => sum + (item.weightKg || 0) * item.quantity,
                0
            )
        )
        const parcelDescription = shipment.items
            .map((item) => `${item.quantity}x ${item.name}`)
            .join(", ")
            .slice(0, 250)

        const shipmentPayload = {
            collection_address: {
                type: "business",
                company: "CANDY GEMS",
                street_address: "112 Race Course Road",
                local_area: "Kenwyn",
                city: "Cape Town",
                zone: "Western Cape",
                country: "ZA",
                code: "7780",
            },
            collection_contact: {
                name: "Hole Lotta Dough",
                mobile_number: "",
                email: "holelottadoughh@gmail.com",
            },
            delivery_address: {
                type: "residential",
                company: "",
                street_address: shipment.customer.address,
                local_area: shipment.customer.suburb,
                city: shipment.customer.city,
                zone: shipment.customer.province,
                country: "ZA",
                code: shipment.customer.postcode,
            },
            delivery_contact: {
                name: `${shipment.customer.name} ${shipment.customer.surname}`.trim(),
                mobile_number: shipment.customer.phone,
                email: shipment.customer.email,
            },
            parcels: [
                {
                    parcel_description: parcelDescription,
                    submitted_length_cm: 25,
                    submitted_width_cm: 20,
                    submitted_height_cm: 10,
                    submitted_weight_kg: Number(totalWeight.toFixed(2)),
                },
            ],
            opt_in_rates: [],
            opt_in_time_based_rates: [],
            special_instructions_collection: `Hole Lotta Dough order ${shipment.orderId}`,
            special_instructions_delivery: "",
            declared_value: Math.round(shipment.declaredValue),
            collection_min_date: collectionDate,
            collection_after: "08:00",
            collection_before: "16:00",
            delivery_min_date: collectionDate,
            delivery_after: "08:00",
            delivery_before: "17:00",
            customer_reference_name: "Order number",
            customer_reference: shipment.orderId,
            service_level_code: shipment.serviceCode,
            mute_notifications: false,
        }

        const shipmentResponse = await fastwayRequest("/shipments", apiKey, {
            method: "POST",
            body: JSON.stringify(shipmentPayload),
        })
        const shipmentData = unwrapData(shipmentResponse)
        const shipmentId = firstValue(shipmentData, ["id", "shipment_id"])

        if (shipmentId === undefined) {
            console.error("Fastway created a shipment without returning its ID.")
            return response.status(502).json({
                error: "Fastway did not return a shipment reference.",
            })
        }

        let labelUrl: string | undefined
        try {
            const labelResponse = await fastwayRequest(
                `/shipments/label?id=${encodeURIComponent(String(shipmentId))}`,
                apiKey
            )
            labelUrl = findUrl(labelResponse)
        } catch (error) {
            // The shipment already exists, so label generation can be retried later.
            console.error("Fastway label generation failed", error)
        }

        return response.status(200).json({
            success: true,
            shipmentId: String(shipmentId),
            trackingReference: String(
                firstValue(shipmentData, [
                    "custom_tracking_reference",
                    "tracking_reference",
                ]) ?? ""
            ),
            shortTrackingReference: String(
                firstValue(shipmentData, ["short_tracking_reference"]) ?? ""
            ),
            ...(labelUrl ? { labelUrl } : {}),
            labelExpiresAt: labelUrl
                ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
                : undefined,
        })
    } catch (error) {
        console.error("Fastway shipment error", error)
        return response.status(400).json({
            error:
                error instanceof Error
                    ? error.message
                    : "The Fastway shipment could not be created.",
        })
    }
}
