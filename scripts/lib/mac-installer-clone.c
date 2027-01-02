#include <sys/clonefile.h>
#include <unistd.h>

int main(int argc, char **argv) {
  if (argc != 3 || geteuid() == 0) return 2;
  return clonefile(argv[1], argv[2], CLONE_NOFOLLOW) == 0 ? 0 : 1;
}
