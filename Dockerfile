FROM apify/actor-node:20

COPY package.json ./

RUN npm install --omit=dev --prefer-offline \
    && echo "Dependencies installed."

COPY dist/ ./dist/
COPY .actor/ ./.actor/

COPY README.md ./
CMD ["node", "dist/main.js"]
