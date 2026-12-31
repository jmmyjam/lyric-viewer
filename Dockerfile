FROM nginx:alpine

COPY dist/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf

RUN chmod 755 /usr/share/nginx/html && \
    chmod 644 /usr/share/nginx/html/*