FROM nginx:alpine

COPY dist/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/templates/default.conf.template

# Must always be defined: the image only substitutes variables that exist, and nginx rejects a leftover placeholder.
ENV SPOTIFY_CLIENT_ID=""

RUN chmod 755 /usr/share/nginx/html && \
    chmod 644 /usr/share/nginx/html/*