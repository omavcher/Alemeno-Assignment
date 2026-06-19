FROM node:20-alpine

# Install openssl for Prisma support on alpine
RUN apk add --no-cache openssl

WORKDIR /usr/src/app

COPY package*.json ./

# Install dependencies
RUN npm install

# Copy Prisma schema and generate client
COPY prisma ./prisma/
RUN npx prisma generate

# Copy code files
COPY . .

EXPOSE 3000

CMD ["npm", "start"]
