export function buildOpenApiDocument(serverUrl: string) {
  return {
    openapi: "3.0.0",
    info: {
      title: "CutSoon Backend API",
      version: "1.0.0",
      description: "Production-grade salon booking backend built on Supabase Edge Functions and Hono.",
    },
    servers: [
      {
        url: serverUrl,
      },
    ],
    tags: [
      { name: "System" },
      { name: "Public" },
      { name: "Auth" },
      { name: "User" },
      { name: "Booking" },
      { name: "Payments" },
      { name: "Owner" },
      { name: "Staff" },
      { name: "Admin" },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
      schemas: {
        ErrorResponse: {
          type: "object",
          properties: {
            error: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: {},
              },
            },
          },
        },
        AvailabilityRequest: {
          type: "object",
          required: ["date", "serviceIds"],
          properties: {
            date: { type: "string", format: "date" },
            serviceIds: {
              type: "array",
              items: { type: "string", format: "uuid" },
            },
            staffId: { type: "string", format: "uuid" },
          },
        },
        BookingRequest: {
          type: "object",
          required: ["salonId", "serviceIds", "date", "startTime"],
          properties: {
            salonId: { type: "string", format: "uuid" },
            serviceIds: {
              type: "array",
              items: { type: "string", format: "uuid" },
            },
            date: { type: "string", format: "date" },
            startTime: { type: "string", example: "10:30" },
            staffId: { type: "string", format: "uuid" },
            notes: { type: "string" },
          },
        },
        PaymentIntentRequest: {
          type: "object",
          required: ["bookingId", "method"],
          properties: {
            bookingId: { type: "string", format: "uuid" },
            method: {
              type: "string",
              enum: ["pay_on_cut", "upi", "card", "netbanking", "wallet"],
            },
          },
        },
        ReviewRequest: {
          type: "object",
          required: ["rating"],
          properties: {
            rating: { type: "integer", minimum: 1, maximum: 5 },
            comment: { type: "string" },
          },
        },
        BookingActionRequest: {
          type: "object",
          required: ["action"],
          properties: {
            action: {
              type: "string",
              enum: ["start", "complete", "cancel", "no-show"],
            },
          },
        },
      },
    },
    paths: {
      "/health": {
        get: {
          tags: ["System"],
          summary: "Health check",
          responses: {
            "200": {
              description: "Backend is healthy",
            },
          },
        },
      },
      "/salons": {
        get: {
          tags: ["Public"],
          summary: "List approved salons",
          parameters: [
            { in: "query", name: "q", schema: { type: "string" } },
            { in: "query", name: "city", schema: { type: "string" } },
            { in: "query", name: "sort", schema: { type: "string", enum: ["rating", "price"] } },
            { in: "query", name: "page", schema: { type: "integer", default: 1 } },
            { in: "query", name: "pageSize", schema: { type: "integer", default: 20 } },
          ],
          responses: {
            "200": { description: "Salon list" },
          },
        },
      },
      "/salons/{id}": {
        get: {
          tags: ["Public"],
          summary: "Get salon detail",
          parameters: [
            { in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Salon detail" },
            "404": { description: "Salon not found" },
          },
        },
      },
      "/salons/{id}/services": {
        get: {
          tags: ["Public"],
          summary: "Get salon services",
          parameters: [
            { in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Service list" },
          },
        },
      },
      "/salons/{id}/staff": {
        get: {
          tags: ["Public"],
          summary: "Get salon staff",
          parameters: [
            { in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Staff list" },
          },
        },
      },
      "/salons/{id}/availability/slots": {
        post: {
          tags: ["Public"],
          summary: "Get available booking slots",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/AvailabilityRequest" },
              },
            },
          },
          responses: {
            "200": { description: "Calculated slots" },
          },
        },
      },
      "/salons/{id}/reviews": {
        get: {
          tags: ["Public"],
          summary: "Get salon reviews",
          responses: {
            "200": { description: "Review list" },
          },
        },
      },
      "/salons/{id}/rating-summary": {
        get: {
          tags: ["Public"],
          summary: "Get salon rating summary",
          responses: {
            "200": { description: "Rating summary" },
          },
        },
      },
      "/auth/me": {
        get: {
          tags: ["Auth"],
          summary: "Get authenticated user",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Authenticated user payload" },
            "401": { description: "Unauthorized" },
          },
        },
      },
      "/users/me": {
        get: {
          tags: ["User"],
          summary: "Get current profile",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Profile with stats" },
          },
        },
        patch: {
          tags: ["User"],
          summary: "Update current profile",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Updated profile" },
          },
        },
      },
      "/users/me/bookings": {
        get: {
          tags: ["User"],
          summary: "List current user bookings",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Booking list" },
          },
        },
      },
      "/bookings": {
        post: {
          tags: ["Booking"],
          summary: "Create booking",
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              in: "header",
              name: "Idempotency-Key",
              schema: { type: "string" },
              description: "Optional booking idempotency key",
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/BookingRequest" },
              },
            },
          },
          responses: {
            "201": { description: "Booking created" },
            "400": { description: "Validation or slot conflict error" },
          },
        },
      },
      "/bookings/{id}": {
        get: {
          tags: ["Booking"],
          summary: "Get booking detail",
          security: [{ bearerAuth: [] }],
          parameters: [
            { in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Booking detail" },
          },
        },
      },
      "/bookings/{id}/cancel": {
        post: {
          tags: ["Booking"],
          summary: "Cancel booking",
          security: [{ bearerAuth: [] }],
          parameters: [
            { in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Booking cancelled" },
          },
        },
      },
      "/bookings/{id}/review": {
        post: {
          tags: ["Booking"],
          summary: "Create review for a completed booking",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ReviewRequest" },
              },
            },
          },
          responses: {
            "201": { description: "Review created" },
          },
        },
      },
      "/payments/intent": {
        post: {
          tags: ["Payments"],
          summary: "Create payment intent or return coming soon",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/PaymentIntentRequest" },
              },
            },
          },
          responses: {
            "201": { description: "Payment intent created" },
            "501": { description: "Payment method coming soon" },
          },
        },
      },
      "/payments/{bookingId}": {
        get: {
          tags: ["Payments"],
          summary: "Get payment records for booking",
          security: [{ bearerAuth: [] }],
          parameters: [
            { in: "path", name: "bookingId", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": { description: "Payment records" },
          },
        },
      },
      "/owner/salons": {
        get: {
          tags: ["Owner"],
          summary: "List owner salons",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Owner salons" },
          },
        },
      },
      "/owner/salons/{id}": {
        get: {
          tags: ["Owner"],
          summary: "Get owner salon detail",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Salon detail with stats" },
          },
        },
        patch: {
          tags: ["Owner"],
          summary: "Update owner salon",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Salon updated" },
          },
        },
      },
      "/owner/salons/{id}/config": {
        get: {
          tags: ["Owner"],
          summary: "Get owner salon config",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Salon config" },
          },
        },
        patch: {
          tags: ["Owner"],
          summary: "Update owner salon config",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Salon config updated" },
          },
        },
      },
      "/owner/salons/{id}/services": {
        get: {
          tags: ["Owner"],
          summary: "List owner salon services",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Service list" },
          },
        },
        post: {
          tags: ["Owner"],
          summary: "Create owner salon service",
          security: [{ bearerAuth: [] }],
          responses: {
            "201": { description: "Service created" },
          },
        },
      },
      "/owner/services/{serviceId}": {
        patch: {
          tags: ["Owner"],
          summary: "Update service",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Service updated" },
          },
        },
        delete: {
          tags: ["Owner"],
          summary: "Delete service",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Service deleted" },
          },
        },
      },
      "/owner/salons/{id}/staff": {
        get: {
          tags: ["Owner"],
          summary: "List salon staff",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Staff list" },
          },
        },
        post: {
          tags: ["Owner"],
          summary: "Create salon staff member",
          security: [{ bearerAuth: [] }],
          responses: {
            "201": { description: "Staff created" },
          },
        },
      },
      "/owner/staff/{id}": {
        patch: {
          tags: ["Owner"],
          summary: "Update staff member",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Staff updated" },
          },
        },
      },
      "/owner/staff/{id}/availability": {
        patch: {
          tags: ["Owner"],
          summary: "Update staff availability",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Availability updated" },
          },
        },
      },
      "/owner/salons/{id}/bookings/today": {
        get: {
          tags: ["Owner"],
          summary: "Get today's owner bookings",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Today's schedule" },
          },
        },
      },
      "/owner/salons/{id}/bookings/current-next": {
        get: {
          tags: ["Owner"],
          summary: "Get current and next owner booking",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Current and next appointments" },
          },
        },
      },
      "/owner/bookings/{id}/action": {
        post: {
          tags: ["Owner"],
          summary: "Perform owner booking action",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/BookingActionRequest" },
              },
            },
          },
          responses: {
            "200": { description: "Booking updated" },
          },
        },
      },
      "/staff/me": {
        get: {
          tags: ["Staff"],
          summary: "Get authenticated staff profile",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Staff profile with stats" },
          },
        },
      },
      "/staff/me/availability": {
        patch: {
          tags: ["Staff"],
          summary: "Update authenticated staff availability",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Availability updated" },
          },
        },
      },
      "/staff/me/bookings/today": {
        get: {
          tags: ["Staff"],
          summary: "Get today's staff bookings",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Today's bookings" },
          },
        },
      },
      "/staff/me/bookings/current-next": {
        get: {
          tags: ["Staff"],
          summary: "Get current and next staff appointments",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Current and next appointments" },
          },
        },
      },
      "/staff/bookings/{id}/action": {
        post: {
          tags: ["Staff"],
          summary: "Perform staff booking action",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/BookingActionRequest" },
              },
            },
          },
          responses: {
            "200": { description: "Booking updated" },
          },
        },
      },
      "/admin/summary": {
        get: {
          tags: ["Admin"],
          summary: "Get admin dashboard summary",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Platform summary" },
          },
        },
      },
      "/admin/salons": {
        get: {
          tags: ["Admin"],
          summary: "List all salons",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Salon list" },
          },
        },
      },
      "/admin/salons/pending-approvals": {
        get: {
          tags: ["Admin"],
          summary: "List pending salon approvals",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Pending salons" },
          },
        },
      },
      "/admin/salons/{id}/approve": {
        post: {
          tags: ["Admin"],
          summary: "Approve salon",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Salon approved" },
          },
        },
      },
      "/admin/salons/{id}/reject": {
        post: {
          tags: ["Admin"],
          summary: "Reject salon",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Salon rejected" },
          },
        },
      },
      "/admin/platform-settings": {
        get: {
          tags: ["Admin"],
          summary: "Get platform settings",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Platform settings" },
          },
        },
        patch: {
          tags: ["Admin"],
          summary: "Update platform settings",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Settings updated" },
          },
        },
      },
      "/admin/reports": {
        get: {
          tags: ["Admin"],
          summary: "Get admin reports",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Revenue and city reports" },
          },
        },
      },
    },
  };
}
