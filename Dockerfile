FROM node:24-alpine AS builder

# Set working directory
WORKDIR /app/frontend

# Install exactly what package-lock.json pins (npm ci fails if it is out of
# sync with package.json) so builds pick up the locked security resolutions.
COPY package.json package-lock.json ./
RUN npm ci -f
COPY . .
RUN VITE_API_URL=__VITE_API_URL__ \
    VITE_API_VERSION=__VITE_API_VERSION__ \
    VITE_ADMIN_EMAIL=__VITE_ADMIN_EMAIL__ \
    VITE_GOOGLE_PROJECT_ID=__VITE_GOOGLE_PROJECT_ID__ \
    VITE_GOOGLE_CLIENT_ID=__VITE_GOOGLE_CLIENT_ID__ \
    VITE_GOOGLE_REDIRECT_URI=__VITE_GOOGLE_REDIRECT_URI__ \
    VITE_IS_SERVICE_ACCOUNT=__VITE_IS_SERVICE_ACCOUNT__ \
    VITE_FEATURE_REQUEST_ACCESS=__VITE_FEATURE_REQUEST_ACCESS__ \
    VITE_FEATURE_LEGACY_LINEAGE_TAB=__VITE_FEATURE_LEGACY_LINEAGE_TAB__ \
    VITE_FEATURE_DATA_DOMAINS=__VITE_FEATURE_DATA_DOMAINS__ \
    npm run build

# EXPOSE 80

# ---------- 2. Build backend and copy frontend build ----------
FROM node:24-alpine AS backend

WORKDIR /app

# Copy backend files. package-lock.json carries the pinned (security-patched)
# transitive versions; npm ci installs exactly those.
COPY backend/package.json backend/package-lock.json ./
RUN npm ci

COPY backend/ ./

# Copy the built React files from previous stage
COPY --from=builder /app/frontend/dist ./dist

# Expose the server port
EXPOSE 8080

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
# Start the server
CMD ["/entrypoint.sh"]
