FROM scratch
COPY bin/linux/xingyu-engine /usr/local/bin/xingyu-engine
COPY bin/linux/xingyu-migrate /usr/local/bin/xingyu-migrate
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/xingyu-engine"]
CMD ["serve"]
